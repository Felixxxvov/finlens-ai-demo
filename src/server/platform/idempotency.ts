import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { RequestIdSchema } from "@/contracts/api";
import { HashSchema, IdSchema, SnapshotRefSchema } from "@/contracts/dto";
import { ApiFailure, fail } from "./errors";
import type { WorkspaceScope } from "./session";
import type { PrivateStore } from "./store";

const OperationSchema = z.enum(["parse", "clarify", "confirm", "screen", "diff"]);
export type Operation = z.infer<typeof OperationSchema>;
export type RunOperation = Extract<Operation, "screen" | "diff">;
const ResultSchema = z.strictObject({
  resultKey: IdSchema,
  latestRun: z.strictObject({ runId: IdSchema, snapshot: SnapshotRefSchema }).optional(),
});
export type ResultReference = z.infer<typeof ResultSchema>;

const common = {
  operation: OperationSchema,
  key: RequestIdSchema,
  fingerprint: HashSchema,
  until: z.int().positive(),
};
const LeaseSchema = z.strictObject({ ...common, state: z.literal("leased"), nonce: z.uuid() });
const CompletedSchema = z.strictObject({ ...common, state: z.literal("completed"), result: ResultSchema });
export const CommittedRunSchema = z.strictObject({
  runId: z.uuid(), snapshot: SnapshotRefSchema, ruleHash: HashSchema, digest: HashSchema,
  retainUntil: z.int().positive(), baseRunId: z.uuid().optional(),
});
export type CommittedRun = z.infer<typeof CommittedRunSchema>;
const WorkspaceStateSchema = z.strictObject({
  entries: z.array(z.discriminatedUnion("state", [LeaseSchema, CompletedSchema])).max(128),
  latestRun: ResultSchema.shape.latestRun,
  committed: CommittedRunSchema.array().max(128).optional(),
});
export type RunLease = Readonly<z.infer<typeof LeaseSchema>>;
type WorkspaceState = z.infer<typeof WorkspaceStateSchema>;
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type RunStart = { kind: "new"; lease: RunLease; latestRun: WorkspaceState["latestRun"] } |
  { kind: "replay"; result: ResultReference };

export function readRunIndex(value: unknown): WorkspaceState {
  return WorkspaceStateSchema.parse(value);
}

const MAX_ATTEMPTS = 4;
const REPLAY_MS = 15 * 60 * 1000;

function canonicalJson(value: Json): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

export function requestFingerprint(value: Json): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function lane(operation: Operation) {
  if (operation === "screen" || operation === "diff") return "run";
  if (operation === "confirm") return "confirm";
  return "intent";
}

function busy() {
  return new ApiFailure({ code: "BUSY", message: "同一工作台已有请求正在处理", retryable: true, retryAfterSeconds: 1 });
}

export function assertRunPublicationWindow(leaseUntil: number, permittedUntil: number, now: number) {
  if (leaseUntil <= now) throw fail("TIMEOUT", "运行租约已结束", true);
  if (!Number.isSafeInteger(permittedUntil) || permittedUntil <= now) throw fail("ACCESS_DENIED", "运行许可已结束");
}

export class IdempotencyCoordinator {
  constructor(private readonly store: PrivateStore, private readonly now = Date.now) {}

  private keyFor(scope: WorkspaceScope) {
    return "workspace-v1/" + requestFingerprint([scope.subjectId, scope.sessionId, scope.workspaceId]);
  }

  private async read(key: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const current = await this.store.read(key, signal);
    return {
      state: current ? WorkspaceStateSchema.parse(current.value) : { entries: [], latestRun: undefined } satisfies WorkspaceState,
      condition: current ? { onlyIfMatch: current.version } : { onlyIfNew: true as const },
    };
  }

  async latestRun(scope: WorkspaceScope, signal?: AbortSignal) {
    return (await this.read(this.keyFor(scope), signal)).state.latestRun;
  }

  async begin(
    scope: WorkspaceScope, operation: Operation, key: string, fingerprint: string,
    deadline: number, signal?: AbortSignal,
  ): Promise<RunStart> {
    const storeKey = this.keyFor(scope);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const { state, condition } = await this.read(storeKey, signal);
      const now = this.now();
      if (deadline <= now) throw fail("TIMEOUT", "请求已超时", true);
      const entries = state.entries.filter((entry) => entry.until > now);
      const existing = entries.find((entry) => entry.operation === operation && entry.key === key);
      if (existing && existing.fingerprint !== fingerprint) {
        throw fail("IDEMPOTENCY_CONFLICT", "同一幂等键的请求内容不同");
      }
      // The caller rechecks authorization and context before exposing a replay.
      if (existing?.state === "completed") return { kind: "replay", result: existing.result };
      if (entries.some((entry) => entry.state === "leased" && lane(entry.operation) === lane(operation))) {
        throw busy();
      }
      if (entries.length >= 128) throw fail("RATE_LIMIT", "工作台短时操作次数已达上限", true);

      const lease = LeaseSchema.parse({ operation, key, fingerprint, until: deadline, nonce: randomUUID(), state: "leased" });
      const result = await this.store.write(storeKey, { ...state, entries: [...entries, lease] }, condition, signal);
      if (result.written) return { kind: "new", lease, latestRun: state.latestRun };
    }
    throw busy();
  }

  // The caller writes immutable artifacts first, then exposes the reference with this single-key CAS.
  async complete(
    scope: WorkspaceScope, lease: RunLease, result: ResultReference, permittedUntil: number, signal?: AbortSignal,
  ): Promise<void> {
    await this.#complete(scope, lease, result, permittedUntil, signal);
  }

  async publishRun(
    scope: WorkspaceScope, lease: RunLease, reference: CommittedRun, permittedUntil: number,
    reauthorize: (signal?: AbortSignal) => Promise<void>, signal?: AbortSignal,
  ) {
    CommittedRunSchema.parse(reference);
    if (reference.runId !== lease.nonce ||
        (lease.operation === "screen" && reference.baseRunId !== undefined) ||
        (lease.operation === "diff" && reference.baseRunId === undefined) || lane(lease.operation) !== "run") {
      throw new Error("Publication does not match the run lease");
    }
    const { runId, snapshot } = reference;
    await this.#complete(scope, lease, { resultKey: runId, latestRun: { runId, snapshot } },
      Math.min(permittedUntil, reference.retainUntil), signal, { reference, reauthorize });
  }

  async #complete(
    scope: WorkspaceScope, lease: RunLease, result: ResultReference, permittedUntil: number, signal?: AbortSignal,
    publication?: { reference: CommittedRun; reauthorize: (signal?: AbortSignal) => Promise<void> },
  ): Promise<void> {
    ResultSchema.parse(result);
    if (result.latestRun && lane(lease.operation) !== "run") throw new Error("Only runs may write latestRun");
    const storeKey = this.keyFor(scope);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const { state, condition } = await this.read(storeKey, signal);
      const current = state.entries.find((entry) => entry.state === "leased" && entry.nonce === lease.nonce &&
        entry.operation === lease.operation && entry.key === lease.key && entry.fingerprint === lease.fingerprint && entry.until === lease.until);
      await publication?.reauthorize(signal);
      const now = this.now();
      if (!current) throw fail("TIMEOUT", "运行租约已结束", true);
      assertRunPublicationWindow(current.until, permittedUntil, now);
      const { operation, key, fingerprint } = current;
      const completed = CompletedSchema.parse({
        operation, key, fingerprint, state: "completed", result, until: Math.min(now + REPLAY_MS, permittedUntil),
      });
      const entries = state.entries.filter((entry) => entry !== current && entry.until > now);
      const committed = state.committed?.filter((entry) => entry.retainUntil > now);
      if (publication) {
        const { reference } = publication;
        if (reference.baseRunId) {
          const base = committed?.find(({ runId }) => runId === reference.baseRunId);
          if (!base || base.runId !== state.latestRun?.runId || base.snapshot.id !== reference.snapshot.id ||
              base.snapshot.hash !== reference.snapshot.hash || reference.retainUntil > base.retainUntil) {
            throw fail("DIFF_NOT_REPRODUCIBLE", "基准必须是仍获准的最近成功运行且使用同一快照");
          }
        }
        if ((committed?.length ?? 0) >= 128) throw fail("RATE_LIMIT", "工作台已达运行保留上限", true);
      }
      const write = await this.store.write(storeKey, {
        entries: [...entries, completed],
        latestRun: result.latestRun ?? state.latestRun,
        ...(publication ? { committed: [...(committed ?? []), publication.reference] } : { committed: state.committed }),
      }, condition, signal);
      if (write.written) return;
    }
    throw busy();
  }
}
