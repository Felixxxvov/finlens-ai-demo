import "server-only";
import type { RunRequest } from "@/contracts/api";
import { ScreeningResultSchema, StrategyDiffSchema } from "@/contracts/dto";
import type { DataAccess, ReadableSnapshot } from "@/server/data/repository";
import type { DataStore } from "@/server/data/retention";
import { sameSnapshot } from "@/server/data/snapshot";
import { requireAccess, type AccessSubject } from "@/server/platform/access";
import { ApiFailure, fail } from "@/server/platform/errors";
import { requestFingerprint } from "@/server/platform/idempotency";
import { bindWorkspace, subjectOf, type Session } from "@/server/platform/session";
import type { ConfirmationReceipt, PublicationFence, WorkspacePublicationPort } from "@/server/platform/workspace-publication";
import { diff, ENGINE_VERSION, screen, type ConfirmedRule, type RunIdentity } from "./engine";
import { projectDiff, projectResult } from "./projection";
import { PublicationRunStore, sameRunScope, type OpenPublication, type PublicationRun } from "./publication-run-store";

export type RunPublication = {
  open: OpenPublication;
  artifacts: DataStore;
  verifyConfirmation: (input: RunRequest, session: Session, port: WorkspacePublicationPort) =>
    (signal?: AbortSignal) => Promise<{ receipt: ConfirmationReceipt; fence: PublicationFence }>;
};

const staleRun = () => fail("STALE_CONTEXT", "原运行无法核对");
const unavailableBase = () => fail("DIFF_NOT_REPRODUCIBLE", "基准必须是可复算的最近成功运行且使用同一快照");
const permissionChanged = () => fail("ACCESS_DENIED", "运行读取、投影或留存许可已变化");
const expiredRun = () => fail("REFERENCE_EXPIRED", "运行引用已结束");

function permittedRetention(version: ReadableSnapshot, now: number) {
  const until = Math.min(version.grant.runRetentionUntil ?? 0, version.retainUntil, version.readableUntil);
  if (!Number.isSafeInteger(until) || until <= now) throw permissionChanged();
  return until;
}

const evidenceOrder = { restricted: 0, source_only: 1, values: 2 } as const;

export function createPublicationRunner(
  options: RunPublication, runs: PublicationRunStore, access: DataAccess,
  bindSnapshot: (input: RunRequest, subject: AccessSubject, signal: AbortSignal) => Promise<ReadableSnapshot>,
  now: () => number,
) {
  return async (input: RunRequest, key: string, session: Session, deadline: number, signal: AbortSignal) => {
    const subject = subjectOf(session);
    const scope = bindWorkspace(session, input.workspaceId);
    const workspaceExpiresAt = session.expires * 1000;
    const port = options.open(scope, workspaceExpiresAt);
    const verify = options.verifyConfirmation(input, session, port);
    await requireAccess(access, subject, { kind: "bootstrap" }, signal);
    const { receipt, fence } = await verify(signal);
    const version = await bindSnapshot(input, subject, signal);
    const retention = permittedRetention(version, now());
    await port.assertCurrent(fence, signal);
    const started = await port.beginRun(fence, input.action, key, requestFingerprint(JSON.parse(JSON.stringify(input))), deadline, signal);
    const baseRunId = input.action === "diff" ? input.baseRunId : undefined;
    if (started.kind === "new" && baseRunId &&
      (started.latestRun?.runId !== baseRunId || !sameSnapshot(started.latestRun.snapshot, input.snapshot))) {
      throw unavailableBase();
    }

    const inScope = (run: PublicationRun) => sameRunScope(run.scope, scope) && run.workspaceExpiresAt === workspaceExpiresAt;
    async function replay(resultKey: string) {
      const run = await runs.locate(resultKey, scope.subjectId, signal);
      if (!run || !inScope(run) || !(await runs.isCommitted(run, signal))) throw expiredRun();
      if (run.engineVersion !== ENGINE_VERSION || run.ruleHash !== receipt.ruleHash ||
          run.baseRunId !== baseRunId || !sameSnapshot(run.snapshot, input.snapshot)) throw staleRun();
      return run;
    }
    const attempt = started.kind === "new"
      ? { lease: started.lease, identity: { runId: started.lease.nonce, executedAt: new Date(now()).toISOString() } }
      : { saved: await replay(started.result.resultKey) };

    const base = baseRunId ? await runs.locate(baseRunId, scope.subjectId, signal) : null;
    if (baseRunId && (!base || !inScope(base) || !(await runs.isCommitted(base, signal)))) throw unavailableBase();
    const saved = attempt.saved;
    const confirmed: ConfirmedRule = saved ?? { rule: receipt.strategy, ruleHash: receipt.ruleHash };
    const identity: RunIdentity = attempt.saved ?? attempt.identity;
    const delta = base && diff(base, confirmed, version.snapshot, identity);
    const computed = delta?.after ?? screen(confirmed, version.snapshot, identity);
    if (saved && saved.digest !== computed.digest) throw staleRun();
    const retainUntil = saved?.retainUntil ?? Math.min(retention, base?.retainUntil ?? Infinity);
    const requiredRetention = Math.min(retainUntil, retention);

    async function project(candidate: ReadableSnapshot, checkSignal: AbortSignal) {
      const evidence = await access.can(subject, { kind: "evidence", runId: identity.runId, snapshot: input.snapshot }, checkSignal)
        ? candidate.grant.evidence : "restricted";
      const grant = { ...candidate.grant, evidence, evidenceInputs: evidence === "values" && candidate.grant.evidenceInputs };
      const after = ScreeningResultSchema.parse(await projectResult(computed.result, { ...candidate, grant }, access, subject, checkSignal));
      const data = delta ? StrategyDiffSchema.parse(projectDiff(delta.result, after, grant)) : after;
      return { data, evidence, inputs: grant.evidenceInputs, save: after.saveProjection };
    }

    const initial = await project(version, signal);
    async function reauthorize(checkSignal = signal) {
      await requireAccess(access, subject, { kind: "bootstrap" }, checkSignal);
      const current = await bindSnapshot(input, subject, checkSignal);
      const projection = await project(current, checkSignal);
      if (requiredRetention <= now() || permittedRetention(current, now()) < requiredRetention ||
          evidenceOrder[projection.evidence] < evidenceOrder[initial.evidence] || (initial.inputs && !projection.inputs) ||
          (initial.save && !projection.save) || (initial.save?.references && !projection.save?.references)) {
        throw permissionChanged();
      }
      if (base && !(await runs.isCommitted(base, checkSignal))) throw unavailableBase();
    }

    let published: PublicationRun;
    if (attempt.lease) {
      await reauthorize();
      await port.assertCurrent(fence, signal);
      if (attempt.lease.until <= now()) throw fail("TIMEOUT", "运行租约已结束", true);
      published = {
        ...identity, ...confirmed, scope, workspaceExpiresAt, leaseUntil: attempt.lease.until,
        engineVersion: ENGINE_VERSION, digest: computed.digest, snapshot: input.snapshot, baseRunId, retainUntil,
      };
      await runs.stage(published, version.metadata.dataLabel === "fixture", signal);
      const active = await verify(signal);
      if (active.receipt.ruleHash !== receipt.ruleHash) throw fail("CONFIRMATION_REQUIRED", "策略确认已变化，请重新确认");
      await port.assertCurrent(fence, signal);
      try {
        await port.publishRun(fence, attempt.lease, {
          snapshot: input.snapshot, digest: computed.digest, retainUntil, baseRunId,
          permittedUntil: Math.min(retainUntil, fence.expiresAt, workspaceExpiresAt),
        }, reauthorize, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ApiFailure) throw error;
        throw fail("TIMEOUT", "发布结果未能确认，请沿用原幂等键重试", true);
      }
    } else {
      published = attempt.saved;
    }

    await reauthorize();
    if (!(await runs.isCommitted(published, signal))) throw expiredRun();
    await port.assertCurrent(fence, signal);
    if (retainUntil <= now()) throw expiredRun();
    if (requiredRetention <= now()) throw permissionChanged();
    signal.throwIfAborted();
    // Save references and projections are released only after the committed reference has been checked.
    return initial.data;
  };
}
