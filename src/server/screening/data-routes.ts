import "server-only";
import { randomUUID } from "node:crypto";
import {
  CatalogDataSchema, CatalogQuerySchema, EvidenceDataSchema, EvidenceParamsSchema, EvidenceQuerySchema,
  RunRequestSchema, SnapshotDataSchema, SnapshotQuerySchema, type RunRequest,
} from "@/contracts/api";
import { metricCatalog, METRIC_VERSION } from "@/contracts/catalog";
import { ExecutedRuleSchema, HashSchema, ScreeningResultSchema, StrategyDiffSchema, type ExecutedRule, type StockUniverse } from "@/contracts/dto";
import { fixedUniverses } from "@/contracts/universes.server";
import { SnapshotRepository, type DataAccess, type ReadableSnapshot } from "@/server/data/repository";
import type { DataStore } from "@/server/data/retention";
import { samePool, sameSnapshot } from "@/server/data/snapshot";
import { requireAccess, type AccessSubject } from "@/server/platform/access";
import type { ServerConfig } from "@/server/platform/config";
import { ApiFailure, fail } from "@/server/platform/errors";
import {
  jsonError, jsonOk, readIdempotencyKey, readJson, readQuery, requestIdOf, requireContractVersion,
} from "@/server/platform/http";
import { IdempotencyCoordinator, requestFingerprint } from "@/server/platform/idempotency";
import { bindWorkspace, requireSession, subjectOf, type Session, type WorkspaceScope } from "@/server/platform/session";
import { budgets, withDeadline } from "@/server/platform/timeout";
import { diff, ENGINE_VERSION, screen, type ConfirmedRule, type RunIdentity } from "./engine";
import { projectDiff, projectEvidence, projectResult, projectStock } from "./projection";
import { PublicationRunStore } from "./publication-run-store";
import { createPublicationRunner, type RunPublication } from "./publication-runs";
import { RunStore, type RunRecord } from "./run-store";

export type VerifyDataConfirmation = (
  input: RunRequest,
  session: Session,
  signal: AbortSignal,
) => Promise<{ strategy: ExecutedRule; ruleHash: string; expiresAt: string }>;

type Options = {
  config: () => ServerConfig;
  access: DataAccess;
  store?: DataStore;
  verifyConfirmation?: VerifyDataConfirmation;
  publication?: RunPublication;
  universes?: readonly StockUniverse[];
  now?: () => number;
};

function notFound() {
  return fail("NOT_FOUND", "运行证据不存在或不可见");
}

const diffRejected = {
  DIFF_NOT_REPRODUCIBLE: "diff-rejected-basis",
  DIFF_NOT_SINGLE_THRESHOLD: "diff-rejected-edit",
} as const;

function rejectedReplay(key: string) {
  if (key === diffRejected.DIFF_NOT_REPRODUCIBLE) throw fail("DIFF_NOT_REPRODUCIBLE", "基准运行无法按同一快照复算");
  if (key === diffRejected.DIFF_NOT_SINGLE_THRESHOLD) throw fail("DIFF_NOT_SINGLE_THRESHOLD", "差分仅允许修改一个原有条件的阈值");
}

export function createDataRoutes(options: Options) {
  const { access, store, verifyConfirmation, publication } = options;
  const now = options.now ?? Date.now;
  const universes = options.universes ?? fixedUniverses;
  const snapshots = store && new SnapshotRepository(store, access, now);
  // T09 selects the layout at composition time for all write entry points.
  const runs = !publication && store ? new RunStore(store) : undefined;
  const idempotency = !publication && store ? new IdempotencyCoordinator(store, now) : undefined;
  const publishedRuns = publication && new PublicationRunStore(publication.artifacts, publication.open, now);
  const publish = publication && publishedRuns && createPublicationRunner(publication, publishedRuns, access, bindSnapshot, now);

  async function handle<T>(request: Request, write: boolean, operation: (session: Session, signal: AbortSignal, started: number) => Promise<T>) {
    const requestId = requestIdOf(request);
    const started = now();
    try {
      requireContractVersion(request);
      const session = requireSession(request, options.config(), write);
      const result = await withDeadline((signal) => operation(session, signal, started), write ? budgets.diff : budgets.read, request.signal);
      return jsonOk(requestId, result);
    } catch (error) {
      return jsonError(requestId, error);
    }
  }

  async function visibleUniverse(subject: AccessSubject, universe: StockUniverse, signal: AbortSignal) {
    return (subject.scope !== "review" || universe.dataLabel === "authorized_real" || universe.dataLabel === "authorized_historical") &&
      (subject.scope !== "demo" || universe.dataLabel === "fixture") &&
      access.can(subject, { kind: "read_snapshot", universe: universe.ref }, signal);
  }

  async function currentConfirmation(input: RunRequest, session: Session, signal: AbortSignal) {
    if (!verifyConfirmation) throw fail("CONFIRMATION_REQUIRED", "策略确认服务尚不可用");
    const receipt = await verifyConfirmation(input, session, signal);
    const expires = Date.parse(receipt.expiresAt);
    if (!Number.isFinite(expires) || expires <= now()) throw fail("CONFIRMATION_REQUIRED", "策略确认已结束，请重新确认");
    return { rule: ExecutedRuleSchema.parse(receipt.strategy), ruleHash: HashSchema.parse(receipt.ruleHash), expires };
  }

  async function bindSnapshot(input: RunRequest, subject: AccessSubject, signal: AbortSignal) {
    const universe = input.strategy.universe;
    await requireAccess(access, subject, { kind: input.action, universe, snapshot: input.snapshot }, signal);
    const catalogPool = universes.find((candidate) => samePool(candidate.ref, universe));
    if (!catalogPool || !(await visibleUniverse(subject, catalogPool, signal))) {
      throw fail("SNAPSHOT_UNAVAILABLE", "没有获准的固定股票池版本");
    }
    let version: ReadableSnapshot | null | undefined;
    try {
      version = await snapshots?.loadSnapshot(subject, universe, input.snapshot, signal);
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.detail.code !== "REFERENCE_EXPIRED") throw error;
      throw fail(input.action === "diff" ? "DIFF_NOT_REPRODUCIBLE" : "SNAPSHOT_STALE", "快照读取许可已结束");
    }
    if (version) {
      const actual = version.snapshot.body.universe;
      const names = new Map(catalogPool.members.map(({ code, name }) => [code, name]));
      if (actual.members.length !== names.size || actual.members.some(({ code, name }) => names.get(code) !== name) ||
        actual.purpose !== catalogPool.purpose || actual.selectionDate !== catalogPool.selectionDate) {
        throw fail("SNAPSHOT_UNAVAILABLE", "快照与固定股票池成员不一致");
      }
    }
    if (input.action === "diff" && (!version?.metadata.reproducible ||
      (version.metadata.status !== "ready" && !version.grant.historicalReplay))) {
      throw fail("DIFF_NOT_REPRODUCIBLE", "无法绑定具有复算许可的原快照");
    }
    if (version?.metadata.status === "stale" && input.action === "screen") {
      throw fail("SNAPSHOT_STALE", "快照早于要求的最新收盘日");
    }
    if (!version || (version.metadata.status !== "ready" && input.action === "screen")) {
      throw fail("SNAPSHOT_UNAVAILABLE", "没有可绑定的获准快照", true);
    }
    return version;
  }

  async function calculate(
    version: ReadableSnapshot, confirmed: ConfirmedRule, identity: RunIdentity, scope: WorkspaceScope,
    subject: AccessSubject, signal: AbortSignal, baseRunId?: string,
  ) {
    let base: RunRecord | null = null;
    if (baseRunId) {
      base = await runs!.inWorkspace(baseRunId, scope, signal);
      if (!base || base.retainUntil <= now()) throw fail("DIFF_NOT_REPRODUCIBLE", "基准运行已无法读取");
    }
    const difference = base && diff(base, confirmed, version.snapshot, identity);
    const computed = difference ? difference.after : screen(confirmed, version.snapshot, identity);
    const after = ScreeningResultSchema.parse(await projectResult(computed.result, version, access, subject, signal));
    const data = difference ? StrategyDiffSchema.parse(projectDiff(difference.result, after, version.grant)) : after;
    return { computed, data, base };
  }

  return {
    catalog: (request: Request) => handle(request, false, async (session, signal) => {
      readQuery(request, CatalogQuerySchema);
      const subject = subjectOf(session);
      await requireAccess(access, subject, { kind: "catalog" }, signal);
      const allowed = await Promise.all(universes.map((universe) => visibleUniverse(subject, universe, signal)));
      return CatalogDataSchema.parse({ metricVersion: METRIC_VERSION, metrics: metricCatalog, universes: universes.filter((_, i) => allowed[i]) });
    }),

    snapshots: (request: Request) => handle(request, false, async (session, signal) => {
      const { universeId, universeVersion, snapshotId } = readQuery(request, SnapshotQuerySchema);
      const subject = subjectOf(session);
      const universe = universes.find((candidate) => candidate.ref.id === universeId);
      if (!universe || !(await visibleUniverse(subject, universe, signal))) throw fail("NOT_FOUND", "股票池不存在或不可见");
      if (universe.ref.version !== universeVersion) throw fail("STALE_CONTEXT", "股票池版本已变化");
      if (snapshotId && !snapshots) throw fail("NOT_FOUND", "快照不存在或不可见");
      const data = await snapshots?.list(subject, universe.ref, snapshotId, signal) ?? { snapshots: [], latestReadyId: null };
      return SnapshotDataSchema.parse(data);
    }),

    run: (request: Request) => handle(request, true, async (session, signal, started) => {
      const key = readIdempotencyKey(request);
      const input = await readJson(request, RunRequestSchema, signal);
      const deadline = started + (input.action === "diff" ? budgets.diff : budgets.screen);
      const left = deadline - now();
      if (left <= 0) throw fail("TIMEOUT", "运行请求已超时", true);
      return withDeadline(async (runSignal) => {
        if (publication) {
          if (!publish) throw fail("DATA_UNAVAILABLE", "运行发布存储尚不可用", true);
          return publish(input, key, session, deadline, runSignal);
        }
        const subject = subjectOf(session);
        const scope = bindWorkspace(session, input.workspaceId);
        const confirmation = await currentConfirmation(input, session, runSignal);
        const confirmed = { rule: confirmation.rule, ruleHash: confirmation.ruleHash };
        const version = await bindSnapshot(input, subject, runSignal);
        if (!idempotency || !runs) throw fail("DATA_UNAVAILABLE", "运行存储尚不可用", true);
        const retention = version.grant.runRetentionUntil;
        if (!retention || !Number.isSafeInteger(retention) || retention <= now()) {
          throw fail("ACCESS_DENIED", "缺少有效的运行留存许可");
        }

        const lease = await idempotency.begin(scope, input.action, key,
          requestFingerprint(JSON.parse(JSON.stringify(input))), deadline, runSignal);
        if (lease.kind === "replay") {
          rejectedReplay(lease.result.resultKey);
          const saved = await runs.inWorkspace(lease.result.resultKey, scope, runSignal);
          if (!saved || saved.retainUntil <= now()) throw fail("REFERENCE_EXPIRED", "运行引用已结束");
          if (saved.ruleHash !== confirmed.ruleHash || !sameSnapshot(saved.snapshot, version.snapshot.ref) || saved.engineVersion !== ENGINE_VERSION) {
            throw fail("STALE_CONTEXT", "原运行与当前已确认上下文不一致");
          }
          const replay = await calculate(version, saved, saved, scope, subject, runSignal, saved.baseRunId);
          if (replay.computed.digest !== saved.digest) throw fail("STALE_CONTEXT", "原运行无法核对");
          return replay.data;
        }

        const baseRunId = input.action === "diff" ? input.baseRunId : undefined;
        const identity = { runId: randomUUID(), executedAt: new Date(now()).toISOString() };
        const permittedUntil = Math.min(retention, version.retainUntil, version.readableUntil, session.expires * 1000, confirmation.expires);
        try {
          if (baseRunId && (lease.latestRun?.runId !== baseRunId || !sameSnapshot(lease.latestRun.snapshot, input.snapshot))) {
            throw fail("DIFF_NOT_REPRODUCIBLE", "基准必须是本工作台的最近成功运行且使用同一快照");
          }
          const { computed, data, base } = await calculate(version, confirmed, identity, scope, subject, runSignal, baseRunId);
          const active = await currentConfirmation(input, session, runSignal);
          if (active.ruleHash !== confirmed.ruleHash) throw fail("CONFIRMATION_REQUIRED", "策略确认已变化，请重新确认");
          const retainUntil = Math.min(retention, version.retainUntil, version.readableUntil, base?.retainUntil ?? Infinity);
          if (retainUntil <= now()) throw fail("ACCESS_DENIED", "运行留存许可已结束");
          await runs.write({ ...identity, ...confirmed, ...scope, engineVersion: ENGINE_VERSION,
            digest: computed.digest, snapshot: input.snapshot, baseRunId, retainUntil }, version.metadata.dataLabel === "fixture", runSignal);
          await idempotency.complete(scope, lease.lease, { resultKey: identity.runId,
            latestRun: { runId: identity.runId, snapshot: input.snapshot } },
          Math.min(retainUntil, permittedUntil, active.expires), runSignal);
          return data;
        } catch (error) {
          // Stable refusals close the lane atomically without updating the latest successful run.
          if (error instanceof ApiFailure && (error.detail.code === "DIFF_NOT_REPRODUCIBLE" || error.detail.code === "DIFF_NOT_SINGLE_THRESHOLD")) {
            await idempotency.complete(scope, lease.lease, { resultKey: diffRejected[error.detail.code] }, permittedUntil, runSignal);
          }
          throw error;
        }
      }, left, signal);
    }),

    evidence: (request: Request, params: Promise<unknown>) => handle(request, false, async (session, signal) => {
      const path = EvidenceParamsSchema.safeParse(await params);
      if (!path.success) throw fail("BAD_REQUEST", "证据路径不符合接口契约");
      const { evidenceId } = readQuery(request, EvidenceQuerySchema);
      const { runId, code } = path.data;
      const subject = subjectOf(session);

      if (publication) {
        if (!publishedRuns || !(await access.can(subject, { kind: "bootstrap" }, signal))) throw notFound();
        const run = await publishedRuns.locate(runId, subject.id, signal);
        if (!run) throw notFound();
        const mayReadEvidence = () => access.can(subject, { kind: "evidence", runId, snapshot: run.snapshot }, signal);
        const recheckAccess = async () => {
          if (!(await access.can(subject, { kind: "bootstrap" }, signal)) || !(await mayReadEvidence())) throw notFound();
        };
        if (!(await mayReadEvidence())) throw notFound();
        const reference = await publishedRuns.referenceStatus(run, signal);
        if (reference === "absent") throw notFound();
        const loadAuthorized = async () => {
          let version: ReadableSnapshot | null | undefined;
          try {
            version = await snapshots?.loadSnapshot(subject, run.rule.universe, run.snapshot, signal);
          } catch (error) {
            if (error instanceof ApiFailure && error.detail.code === "REFERENCE_EXPIRED") {
              await recheckAccess();
              const pool = universes.find(({ ref }) => samePool(ref, run.rule.universe));
              if (!pool?.members.some((member) => member.code === code)) throw notFound();
            }
            throw error;
          }
          if (!version) throw notFound();
          if (!version.snapshot.body.universe.members.some((member) => member.code === code)) throw notFound();
          if (!version.metadata.reproducible || run.engineVersion !== ENGINE_VERSION) {
            await recheckAccess();
            throw fail("REFERENCE_EXPIRED", "原证据版本已无法复算");
          }
          return version;
        };
        const version = await loadAuthorized();
        const output = screen(run, version.snapshot, run);
        if (output.digest !== run.digest) {
          await recheckAccess();
          throw fail("REFERENCE_EXPIRED", "原证据已无法核对");
        }
        const stock = output.result.stocks.find((item) => item.stock.code === code);
        const evidence = output.evidence.filter((item) => item.code === code && (!evidenceId || item.id === evidenceId));
        if (!stock || !evidence.length) throw notFound();

        const current = await loadAuthorized();
        await recheckAccess();
        const latestReference = await publishedRuns.referenceStatus(run, signal);
        if (latestReference === "absent") throw notFound();
        if (latestReference === "expired" || current.readableUntil <= now()) {
          throw fail("REFERENCE_EXPIRED", "运行证据读取许可已结束");
        }
        signal.throwIfAborted();
        return EvidenceDataSchema.parse({ runId, stock: projectStock(stock, current.grant),
          evidence: evidence.map((item) => projectEvidence(item, current.grant, !!evidenceId)) });
      }

      const run = await runs?.read(runId, subject.id, signal);
      if (!run || !(await access.can(subject, { kind: "evidence", runId, snapshot: run.snapshot }, signal))) throw notFound();
      const version = await snapshots?.loadSnapshot(subject, run.rule.universe, run.snapshot, signal);
      if (!version) throw notFound();
      if (run.retainUntil <= now()) throw fail("REFERENCE_EXPIRED", "运行证据读取许可已结束");
      if (run.engineVersion !== ENGINE_VERSION || !version.metadata.reproducible) throw fail("REFERENCE_EXPIRED", "原证据版本已无法复算");
      const output = screen(run, version.snapshot, { runId, executedAt: run.executedAt });
      if (output.digest !== run.digest) throw fail("REFERENCE_EXPIRED", "原证据已无法核对");
      const stock = output.result.stocks.find((item) => item.stock.code === code);
      const evidence = output.evidence.filter((item) => item.code === code && (!evidenceId || item.id === evidenceId))
        .map((item) => projectEvidence(item, version.grant, !!evidenceId));
      if (!stock || !evidence.length) throw notFound();
      return EvidenceDataSchema.parse({ runId, stock: projectStock(stock, version.grant), evidence });
    }),
  };
}
