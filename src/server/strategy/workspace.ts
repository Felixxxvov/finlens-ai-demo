import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ConfirmationDataSchema, RequestIdSchema } from "@/contracts/api";
import { HashSchema, IdSchema, PoolRefSchema, UserIntentSchema } from "@/contracts/dto";
import { ApiFailure, fail } from "@/server/platform/errors";
import { requestFingerprint } from "@/server/platform/idempotency";
import type { WorkspaceScope } from "@/server/platform/session";
import type { PrivateStore } from "@/server/platform/store";

const operation = z.enum(["parse", "clarify", "confirm"]);
const leaseSchema = z.strictObject({
  key: RequestIdSchema, action: operation, fingerprint: HashSchema, nonce: z.uuid(), until: z.int(),
});
const proposalSchema = z.strictObject({
  intent: UserIntentSchema, universe: PoolRefSchema, rounds: z.int().min(0).max(3),
  discarded: z.array(IdSchema).max(3),
});
const submissionSchema = z.strictObject({ id: IdSchema, revision: z.int(), fingerprint: HashSchema });
const confirmationSchema = z.strictObject({
  nonce: z.uuid(), expires: z.int(), data: ConfirmationDataSchema,
});
const stateSchema = z.strictObject({
  expiresAt: z.int().positive(),
  proposal: proposalSchema.optional(),
  lease: leaseSchema.optional(),
  replays: z.array(z.strictObject({
    key: RequestIdSchema, action: operation, fingerprint: HashSchema, until: z.int(), result: IdSchema,
  })).max(128),
  drafts: z.array(submissionSchema).max(32),
  activeDraft: IdSchema.optional(),
  confirmation: confirmationSchema.optional(),
});
export type WorkspaceState = z.infer<typeof stateSchema>;
export type Replay = WorkspaceState["replays"][number];
export type Lease = z.infer<typeof leaseSchema>;
export const legacyStrategyPrefix = "t05-workspace-v1/";

// Use the same deadline predicate for logical reads and durable cleanup.
export function pruneStrategyState(state: WorkspaceState, now: number): boolean {
  let changed = false;
  if (state.lease && state.lease.until <= now) {
    delete state.lease;
    changed = true;
  }
  if (state.confirmation && state.confirmation.expires <= now) {
    delete state.confirmation;
    changed = true;
  }
  const replays = state.replays.filter(({ until }) => until > now);
  if (replays.length === state.replays.length) return changed;
  state.replays = replays;
  return true;
}

export function readStrategyState(value: unknown) {
  return stateSchema.parse(value);
}

export function busy() {
  return new ApiFailure({ code: "BUSY", message: "当前工作台已有操作在途，请稍后重试", retryable: true, retryAfterSeconds: 1 });
}
export function stale() {
  return fail("STALE_CONTEXT", "工作台版本已变化，请刷新当前草稿或问题");
}

export class StrategyWorkspace {
  private readonly key: string;
  constructor(private readonly store: PrivateStore, readonly scope: WorkspaceScope,
              readonly expires: number, readonly now = Date.now) {
    this.key = legacyStrategyPrefix + requestFingerprint([scope.subjectId, scope.sessionId, scope.workspaceId]);
  }

  private ensureActive(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.expires <= this.now()) throw fail("SESSION_REQUIRED", "会话已到期，请重新初始化");
  }

  private async readEntry(signal?: AbortSignal) {
    this.ensureActive(signal);
    const record = await this.store.read(this.key, signal);
    this.ensureActive(signal);
    const state: WorkspaceState = record ? readStrategyState(record.value) : {
      replays: [], drafts: [], expiresAt: this.expires,
    };
    const now = this.now();
    if (state.expiresAt !== this.expires || state.expiresAt <= now) {
      throw fail("SESSION_REQUIRED", "会话已到期，请重新初始化");
    }
    pruneStrategyState(state, now);
    return {
      state,
      condition: record ? { onlyIfMatch: record.version } : { onlyIfNew: true as const },
    };
  }

  async read(signal?: AbortSignal): Promise<WorkspaceState> {
    return (await this.readEntry(signal)).state;
  }

  async change<T>(modify: (state: WorkspaceState) => { result: T; write?: true }, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { state, condition } = await this.readEntry(signal);
      const { result, write } = modify(state);
      this.ensureActive(signal);
      if (!write || (await this.store.write(this.key, state, condition, signal)).written) return result;
    }
    throw busy();
  }

  replay(state: WorkspaceState, action: Replay["action"], key: string, fingerprint: string) {
    const previous = state.replays.find((item) => item.action === action && item.key === key);
    if (previous && previous.fingerprint !== fingerprint) throw fail("IDEMPOTENCY_CONFLICT", "同一幂等键的请求内容不同");
    return previous;
  }

  remember(state: WorkspaceState, action: Replay["action"], key: string, fingerprint: string, result: string) {
    if (state.replays.length >= 128) throw fail("RATE_LIMIT", "工作台操作次数已达上限，请稍后重试", true);
    state.replays.push({ action, key, fingerprint, result, until: Math.min(this.now() + 900000, this.expires) });
  }

  newLease(key: string, action: "parse" | "clarify", fingerprint: string, deadline: number): Lease {
    return { action, key, fingerprint, nonce: randomUUID(), until: Math.min(deadline, this.expires) };
  }
}

export async function takeModelQuota(store: PrivateStore, subjectId: string, signal?: AbortSignal, now = Date.now) {
  const minute = Math.floor(now() / 60000);
  const meter = z.strictObject({ minute: z.int(), count: z.int().nonnegative() });
  // Count per-subject first; even a globally rejected attempt consumes the subject's current window.
  for (const [bucket, limit] of [[requestFingerprint(subjectId), 6], ["global", 60]] as const) {
    const key = "t05-model-rate-v1/" + bucket;
    let reserved = false;
    for (let attempt = 0; attempt < 5 && !reserved; attempt++) {
      signal?.throwIfAborted();
      const entry = await store.read(key, signal);
      const previous = entry && meter.parse(entry.value);
      const count = previous?.minute === minute ? previous.count : 0;
      if (count >= limit) throw new ApiFailure({
        code: "RATE_LIMIT", message: "AI 解析次数已达上限，请稍后重试或手动编辑条件", retryable: true,
        retryAfterSeconds: Math.max(1, Math.ceil(((minute + 1) * 60000 - now()) / 1000)),
      });
      reserved = (await store.write(key, { minute, count: count + 1 },
        entry ? { onlyIfMatch: entry.version } : { onlyIfNew: true }, signal)).written;
    }
    if (!reserved) throw busy();
  }
}
