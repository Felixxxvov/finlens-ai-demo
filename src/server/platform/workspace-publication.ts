import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DateTimeSchema, ExecutedRuleSchema, HashSchema } from "@/contracts/dto";
import { fail } from "./errors";
import {
  assertRunPublicationWindow, IdempotencyCoordinator, readRunIndex, requestFingerprint,
  type CommittedRun, type RunLease, type RunOperation,
} from "./idempotency";
import type { WorkspaceScope } from "./session";
import type { PrivateStore, StoreEntry } from "./store";

const slotSchema = z.strictObject({ version: z.uuid(), value: z.unknown() });
const stateSchema = z.strictObject({
  expiresAt: z.int().positive(), strategy: slotSchema.optional(), runs: slotSchema.optional(), closed: z.literal(true).optional(),
});
const receiptSchema = z.strictObject({ strategy: ExecutedRuleSchema, ruleHash: HashSchema, expiresAt: DateTimeSchema });
type Slot = "strategy" | "runs";
const issuedFence: unique symbol = Symbol("workspace publication fence");
export type ConfirmationReceipt = z.infer<typeof receiptSchema>;
export type PublicationFence = Readonly<{
  [issuedFence]: true; workspace: string; strategyVersion: string; ruleHash: string; expiresAt: number;
}>;
export type PublicationInput = Omit<CommittedRun, "runId" | "ruleHash"> & { permittedUntil: number };
export type ReauthorizePublication = (signal?: AbortSignal) => Promise<void>;
export type WorkspacePublicationPort = Pick<WorkspacePublication,
  "strategyStore" | "verify" | "assertCurrent" | "beginRun" | "publishRun" | "readCommitted" | "readRunReference" | "canEraseRun">;
export const publicationWorkspacePrefix = "workspace-publication-v1/";
const strategyPrefix = "t05-workspace-v1/";
const runsPrefix = "workspace-v1/";

async function pruneWorkspace(store: PrivateStore, key: string, now: () => number, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 4; attempt++) {
    signal?.throwIfAborted();
    const entry = await store.read(key, signal);
    if (!entry) return { changed: false, state: null };
    const state = stateSchema.parse(entry.value);
    const time = now();
    const close = state.expiresAt <= time || state.closed;
    const runs = state.runs && readRunIndex(state.runs.value);
    const entries = close ? [] : runs?.entries.filter(({ until }) => until > time) ?? [];
    const committed = runs?.committed?.filter(({ retainUntil }) => retainUntil > time);
    const dropLatest = close || Boolean(runs?.latestRun && runs.committed &&
      !committed?.some(({ runId }) => runId === runs.latestRun?.runId));
    const changed = (close && !state.closed) || (runs && (entries.length !== runs.entries.length ||
      committed?.length !== runs.committed?.length || (dropLatest && runs.latestRun)));
    if (!changed) return { changed: false, state };
    const next = {
      ...state,
      ...(close ? { closed: true as const, strategy: undefined } : {}),
      runs: runs && (!close || committed?.length) ? {
        version: randomUUID(), value: { entries, committed, latestRun: dropLatest ? undefined : runs.latestRun },
      } : undefined,
    };
    if ((await store.write(key, next, { onlyIfMatch: entry.version }, signal)).written) return { changed: true, state: next };
  }
  throw fail("BUSY", "工作台正在更新，请稍后重试", true);
}

export async function sweepPublicationWorkspaces(
  store: PrivateStore, keys: AsyncIterable<string>, signal?: AbortSignal, now = Date.now,
) {
  let pruned = 0;
  for await (const key of keys) {
    if (!/^workspace-publication-v1\/[a-f0-9]{64}$/.test(key)) continue;
    if ((await pruneWorkspace(store, key, now, signal)).changed) pruned++;
  }
  return pruned;
}

// Both module views use the same backing ETag. Only the logical slot version is exposed to each caller.
export class WorkspacePublication {
  private readonly suffix: string;
  private readonly key: string;

  constructor(private readonly store: PrivateStore, private readonly scope: WorkspaceScope,
              private readonly expiresAt: number, private readonly now = Date.now) {
    this.suffix = requestFingerprint([scope.subjectId, scope.sessionId, scope.workspaceId]);
    this.key = publicationWorkspacePrefix + this.suffix;
  }

  private async current(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.expiresAt <= this.now()) throw fail("SESSION_REQUIRED", "会话已到期，请重新初始化");
    const entry = await this.store.read(this.key, signal);
    const state = stateSchema.parse(entry ? entry.value : { expiresAt: this.expiresAt });
    if (state.closed || state.expiresAt !== this.expiresAt || state.expiresAt <= this.now()) {
      throw fail("SESSION_REQUIRED", "会话已到期，请重新初始化");
    }
    return { state, entry };
  }

  private checkFence(fence: PublicationFence, version?: string) {
    if (!fence[issuedFence] || fence.workspace !== this.key || fence.strategyVersion !== version || fence.expiresAt <= this.now()) {
      throw fail("CONFIRMATION_REQUIRED", "策略确认已变化或结束，请重新确认");
    }
  }

  private view(slot: Slot, options?: { fence: PublicationFence; beforeWrite?: () => void } | { pinned: StoreEntry }): PrivateStore {
    const keyForSlot = (slot === "strategy" ? strategyPrefix : runsPrefix) + this.suffix;
    const owns = (key: string) => {
      if (key === keyForSlot) return true;
      if (key.startsWith(strategyPrefix) || key.startsWith(runsPrefix) || key.startsWith(publicationWorkspacePrefix)) {
        throw new Error("Workspace state is outside this store view");
      }
      return false;
    };
    const check = (version?: string) => {
      if (options && "fence" in options) this.checkFence(options.fence, version);
    };

    return {
      read: async (key, signal) => {
        if (!owns(key)) return this.store.read(key, signal);
        if (options && "pinned" in options) {
          signal?.throwIfAborted();
          return structuredClone(options.pinned);
        }
        const { state } = await this.current(signal);
        check(state.strategy?.version);
        return state[slot] ?? null;
      },
      write: async (key, value, condition, signal) => {
        if (options && "pinned" in options) throw new Error("Confirmation verification is read-only");
        if (!owns(key)) return this.store.write(key, value, condition, signal);
        const { state, entry } = await this.current(signal);
        check(state.strategy?.version);
        const previous = state[slot];
        if ("onlyIfNew" in condition ? previous !== undefined : previous?.version !== condition.onlyIfMatch) {
          return { written: false };
        }
        const version = randomUUID();
        const update = { ...state, [slot]: { version, value } };
        if (options && "fence" in options) options.beforeWrite?.();
        const commit = await this.store.write(this.key, update,
          entry ? { onlyIfMatch: entry.version } : { onlyIfNew: true }, signal);
        return commit.written ? { written: true, version } : { written: false };
      },
    };
  }

  strategyStore() { return this.view("strategy"); }
  // Kept for the first-stage differential regression. Business callers use the run methods below.
  runStore(fence?: PublicationFence) { return this.view("runs", fence && { fence }); }

  async verify(verify: (store: PrivateStore) => Promise<ConfirmationReceipt>, signal?: AbortSignal) {
    const { state } = await this.current(signal);
    if (!state.strategy) throw fail("CONFIRMATION_REQUIRED", "请先确认当前工作台策略");
    const receipt = receiptSchema.parse(await verify(this.view("strategy", { pinned: state.strategy })));
    signal?.throwIfAborted();
    const fence = Object.freeze({ [issuedFence]: true as const, workspace: this.key, strategyVersion: state.strategy.version,
      ruleHash: receipt.ruleHash, expiresAt: Math.min(Date.parse(receipt.expiresAt), this.expiresAt) });
    this.checkFence(fence, state.strategy.version);
    return { receipt, fence };
  }

  async assertCurrent(fence: PublicationFence, signal?: AbortSignal) {
    const { state } = await this.current(signal);
    this.checkFence(fence, state.strategy?.version);
  }

  beginRun(fence: PublicationFence, operation: RunOperation, key: string, fingerprint: string, deadline: number, signal?: AbortSignal) {
    const store = this.view("runs", { fence, beforeWrite: () => {
      if (deadline <= this.now()) throw fail("TIMEOUT", "请求已超时", true);
    } });
    return new IdempotencyCoordinator(store, this.now).begin(this.scope, operation, key, fingerprint, deadline, signal);
  }

  async publishRun(fence: PublicationFence, lease: RunLease, input: PublicationInput,
    reauthorize: ReauthorizePublication, signal?: AbortSignal): Promise<CommittedRun> {
    const { permittedUntil, ...reference } = input;
    if (!Number.isSafeInteger(permittedUntil)) throw fail("ACCESS_DENIED", "缺少有效的运行许可期限");
    const run = { ...reference, runId: lease.nonce, ruleHash: fence.ruleHash };
    const cutoff = Math.min(permittedUntil, fence.expiresAt, this.expiresAt, input.retainUntil);
    const store = this.view("runs", { fence, beforeWrite: () => assertRunPublicationWindow(lease.until, cutoff, this.now()) });
    await new IdempotencyCoordinator(store, this.now).publishRun(this.scope, lease, run, cutoff, reauthorize, signal);
    return run;
  }

  async readCommitted(runId: string, signal?: AbortSignal): Promise<CommittedRun | null> {
    const reference = await this.readRunReference(runId, signal);
    return reference && reference.retainUntil > this.now() ? reference : null;
  }

  // Expired references may still exist until a CAS prunes them. Only an authorized
  // evidence lookup may use this as proof of a prior commit; it never grants access.
  async readRunReference(runId: string, signal?: AbortSignal): Promise<CommittedRun | null> {
    signal?.throwIfAborted();
    const entry = await this.store.read(this.key, signal);
    if (!entry) return null;
    const state = stateSchema.parse(entry.value);
    if (state.expiresAt !== this.expiresAt || !state.runs) return null;
    return readRunIndex(state.runs.value).committed?.find((run) => run.runId === runId) ?? null;
  }

  // The caller owns artifact storage and may delete only an immutable, never-reused run ID.
  async canEraseRun(runId: string, leaseUntil: number, signal?: AbortSignal) {
    if (!Number.isSafeInteger(leaseUntil) || leaseUntil > this.now()) return false;
    const { state } = await pruneWorkspace(this.store, this.key, this.now, signal);
    if (!state || state.expiresAt !== this.expiresAt) return false;
    const runs = state.runs && readRunIndex(state.runs.value);
    return !runs?.committed?.some((run) => run.runId === runId) &&
      !runs?.entries.some((entry) => entry.state === "leased" && entry.nonce === runId);
  }
}
