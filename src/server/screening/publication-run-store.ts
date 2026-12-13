import "server-only";
import { z } from "zod";
import { WorkspaceIdSchema } from "@/contracts/api";
import { DateTimeSchema, ExecutedRuleSchema, HashSchema, IdSchema, SnapshotRefSchema } from "@/contracts/dto";
import { writeRetained, type DataStore } from "@/server/data/retention";
import { sameSnapshot } from "@/server/data/snapshot";
import { ApiFailure, fail } from "@/server/platform/errors";
import { requestFingerprint } from "@/server/platform/idempotency";
import type { WorkspaceScope } from "@/server/platform/session";
import type { WorkspacePublicationPort } from "@/server/platform/workspace-publication";

export const publicationRunArtifactPrefix = "runs-publication-v1/";
const runIdSchema = z.uuid();
const record = z.strictObject({
  runId: runIdSchema, executedAt: DateTimeSchema, engineVersion: IdSchema, digest: HashSchema, ruleHash: HashSchema,
  rule: ExecutedRuleSchema, snapshot: SnapshotRefSchema, baseRunId: runIdSchema.optional(),
  scope: z.strictObject({ subjectId: IdSchema, sessionId: z.uuid(), workspaceId: WorkspaceIdSchema }),
  workspaceExpiresAt: z.int().positive(), retainUntil: z.int().positive(), leaseUntil: z.int().positive(),
}).refine((run) =>
  Date.parse(run.executedAt) < Math.min(run.leaseUntil, run.retainUntil, run.workspaceExpiresAt) &&
  run.runId !== run.baseRunId);

export type PublicationRun = z.infer<typeof record>;
export type OpenPublication = (scope: WorkspaceScope, originalExpiresAt: number) => WorkspacePublicationPort;

export function sameRunScope(a: WorkspaceScope, b: WorkspaceScope) {
  return a.subjectId === b.subjectId && a.sessionId === b.sessionId && a.workspaceId === b.workspaceId;
}

function matchesKey(value: unknown, runId: string) {
  const parsed = record.safeParse(value);
  return parsed.success && parsed.data.runId === runId ? parsed.data : null;
}

export class PublicationRunStore {
  constructor(private readonly store: DataStore, private readonly open: OpenPublication, private readonly now = Date.now) {}

  async stage(run: PublicationRun, fixture: boolean, signal: AbortSignal) {
    const saved = record.parse(run);
    const key = publicationRunArtifactPrefix + saved.runId;
    signal.throwIfAborted();
    try {
      const result = await writeRetained(this.store, key, saved, saved.retainUntil, fixture, signal);
      if (result.written) return;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ApiFailure && !["TIMEOUT", "BUSY"].includes(error.detail.code)) throw error;
    }
    // A lost write acknowledgement can only be reconciled against this immutable key.
    const unknownOutcome = fail("TIMEOUT", "暂存结果未能确认，请沿用原幂等键重试", true);
    const prior = await this.store.read(key, signal).catch(() => {
      signal.throwIfAborted();
      throw unknownOutcome;
    });
    const previous = matchesKey(prior?.value, saved.runId);
    const fingerprint = (value: PublicationRun) => requestFingerprint(JSON.parse(JSON.stringify(value)));
    if (!previous || fingerprint(previous) !== fingerprint(saved)) throw unknownOutcome;
  }

  async locate(runId: string, subjectId: string, signal: AbortSignal) {
    if (!runIdSchema.safeParse(runId).success) return null;
    const entry = await this.store.read(publicationRunArtifactPrefix + runId, signal);
    const run = matchesKey(entry?.value, runId);
    return run?.scope.subjectId === subjectId ? run : null;
  }

  async isCommitted(run: PublicationRun, signal: AbortSignal) {
    return (await this.referenceStatus(run, signal)) === "committed";
  }

  async referenceStatus(run: PublicationRun, signal: AbortSignal) {
    const reference = await this.open(run.scope, run.workspaceExpiresAt).readRunReference(run.runId, signal);
    if (!reference || reference.ruleHash !== run.ruleHash || reference.digest !== run.digest ||
      reference.retainUntil !== run.retainUntil || reference.baseRunId !== run.baseRunId ||
      !sameSnapshot(reference.snapshot, run.snapshot)) return "absent";
    return reference.retainUntil > this.now() ? "committed" : "expired";
  }
}

// Artifacts must stay strongly readable until fenced cleanup. Independent TTL or
// deletion can race a dispatched CAS. A deleted nonce is never allocated again.
export interface RunCleanupStore extends DataStore {
  keys(prefix: string, signal?: AbortSignal): AsyncIterable<string>;
  eraseRunArtifact(key: string, version: string, signal?: AbortSignal): Promise<boolean>;
}

export async function sweepPublicationRuns(store: RunCleanupStore, open: OpenPublication, signal?: AbortSignal, now = Date.now) {
  const counts = { erased: 0, deferred: 0, retry: 0 };
  const invalidKeys: string[] = [];
  const prefix = publicationRunArtifactPrefix;
  for await (const key of store.keys(prefix, signal)) {
    signal?.throwIfAborted();
    const runId = key.slice(prefix.length);
    if (!key.startsWith(prefix) || !runIdSchema.safeParse(runId).success) {
      invalidKeys.push(key);
      continue;
    }
    try {
      const entry = await store.read(key, signal);
      if (!entry) continue;
      const run = matchesKey(entry.value, runId);
      if (!run) {
        invalidKeys.push(key);
        continue;
      }
      const publication = open(run.scope, run.workspaceExpiresAt);
      if (!(await publication.canEraseRun(runId, run.leaseUntil, signal))) {
        // Beyond both deadlines, a valid workspace can no longer have an active claim.
        if (Math.max(run.leaseUntil, run.retainUntil) <= now()) invalidKeys.push(key);
        else counts.deferred++;
        continue;
      }
      // canEraseRun prunes the expired lease/reference by CAS. A previously dispatched
      // publish must either win before that proof or lose against the changed ETag.
      if (await store.eraseRunArtifact(key, entry.version, signal)) counts.erased++;
      else counts.retry++;
    } catch {
      signal?.throwIfAborted();
      counts.retry++;
    }
  }
  return { ...counts, invalidKeys };
}
