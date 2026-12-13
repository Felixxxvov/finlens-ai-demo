import { metricCatalog, METRIC_VERSION } from "@/contracts/catalog";
import { FinanceDecimal, isCanonicalThreshold } from "@/contracts/decimal";
import {
  ExecutedRuleSchema, type ConditionEvaluation, type ExecutedRule, type MetricEvidence, type MetricId,
  type ScreeningResult, type StockResult, type StrategyDiff,
} from "@/contracts/dto";
import { fail } from "@/server/platform/errors";
import { requestFingerprint } from "@/server/platform/idempotency";
import { samePool, sameSnapshot, supportsSnapshot, type Snapshot } from "@/server/data/snapshot";
import { metricEvidence } from "./metrics";

export const ENGINE_VERSION = "screening-v1";
export type ConfirmedRule = { rule: ExecutedRule; ruleHash: string };
export type RunIdentity = { runId: string; executedAt: string };
export type Calculation = { result: ScreeningResult; evidence: MetricEvidence[]; digest: string };

function assertExecutable(rule: ExecutedRule, snapshot: Snapshot) {
  if (!samePool(rule.universe, snapshot.body.manifest.universe) || !supportsSnapshot(snapshot) || rule.metricVersion !== METRIC_VERSION) {
    throw fail("STALE_CONTEXT", "策略、快照与指标版本不一致");
  }
  const parsed = ExecutedRuleSchema.safeParse(rule);
  if (!parsed.success || new Set(rule.conditions.map(({ id }) => id)).size !== rule.conditions.length ||
    rule.conditions.some((condition) => {
      const metric = metricCatalog.find(({ id }) => id === condition.metricId);
      return !metric?.enabled || condition.unit !== metric.unit || !metric.operators.includes(condition.op) ||
        !isCanonicalThreshold(condition.threshold);
    })) {
    throw fail("STRATEGY_INVALID", "规则包含无法执行的条件");
  }
}

function evaluate(condition: ExecutedRule["conditions"][number], evidence: MetricEvidence): ConditionEvaluation {
  const { reasons, comparisonValue, display } = evidence;
  const { id: conditionId, ...comparison } = condition;
  const fields = { conditionId, ...comparison, evidenceId: evidence.id, display };
  if (comparisonValue === null) {
    const confirmedNonPositivePe = evidence.metricId === "pe_ttm" && evidence.sourceState === "available" &&
      evidence.applicability === "not_applicable" && evidence.quoteDate !== undefined &&
      evidence.calculated !== null && new FinanceDecimal(evidence.calculated).lte(0) &&
      reasons.length === 1 && reasons[0] === "PE_NON_POSITIVE";
    return {
      ...fields, reasons: reasons.length ? reasons : ["INVALID_VALUE"],
      verdict: confirmedNonPositivePe ? "fail" : "unknown",
    };
  }
  const cmp = new FinanceDecimal(comparisonValue).cmp(comparison.threshold);
  const meets = { gt: cmp > 0, gte: cmp >= 0, lt: cmp < 0, lte: cmp <= 0, eq: cmp === 0 }[comparison.op];
  return { ...fields, verdict: meets ? "pass" : "fail", reasons: [meets ? "THRESHOLD_MET" : "THRESHOLD_NOT_MET", ...reasons] };
}

export function screen(confirmed: ConfirmedRule, snapshot: Snapshot, identity: RunIdentity): Calculation {
  const { rule, ruleHash } = confirmed;
  assertExecutable(rule, snapshot);
  const conditions = [...rule.conditions].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const metrics = [...new Set(conditions.map(({ metricId }) => metricId))];
  const coverage = metrics.map((metricId) => ({ metricId, comparable: 0, notApplicable: 0, undetermined: 0 }));
  const evidence: MetricEvidence[] = [];
  const counts = { included: 0, excluded: 0, pending: 0 };
  const stocks = snapshot.body.stocks.map((inputs, i): StockResult => {
    const byMetric = new Map<MetricId, MetricEvidence>();
    for (const row of coverage) {
      const item = metricEvidence(row.metricId, inputs, snapshot);
      evidence.push(item);
      byMetric.set(row.metricId, item);
      const category = item.applicability === "not_applicable" ? "notApplicable"
        : item.comparisonValue !== null ? "comparable" : "undetermined";
      row[category]++;
    }
    const evaluations = conditions.map((condition) => evaluate(condition, byMetric.get(condition.metricId)!));
    const verdict = evaluations.some((row) => row.verdict === "fail") ? "excluded"
      : evaluations.every((row) => row.verdict === "pass") ? "included" : "pending";
    counts[verdict]++;
    return { stock: snapshot.body.universe.members[i], verdict, conditions: evaluations };
  });
  const { dataLabel } = snapshot.body.manifest;
  const { runId, executedAt } = identity;
  const result: ScreeningResult = {
    runId, executedAt, strategy: { ...rule, conditions }, ruleHash, snapshot: snapshot.ref, dataLabel,
    engineVersion: ENGINE_VERSION, sampleCount: stocks.length, stocks, counts, coverage, saveProjection: null,
  };
  const digest = requestFingerprint(JSON.parse(JSON.stringify({
    snapshot: result.snapshot, engineVersion: ENGINE_VERSION, ruleHash, conditions, stocks, counts, coverage, evidence,
  })));
  return { result, evidence, digest };
}

export type DiffBase = RunIdentity & ConfirmedRule & { snapshot: Snapshot["ref"]; engineVersion: string; digest: string };

export function diff(base: DiffBase, confirmed: ConfirmedRule, snapshot: Snapshot, identity: RunIdentity) {
  const previous = base.rule.conditions;
  const next = confirmed.rule.conditions;
  if (base.engineVersion !== ENGINE_VERSION || !sameSnapshot(base.snapshot, snapshot.ref) ||
    !samePool(base.rule.universe, confirmed.rule.universe) || base.rule.metricVersion !== confirmed.rule.metricVersion) {
    throw fail("DIFF_NOT_REPRODUCIBLE", "差分需绑定原快照、股票池与指标版本");
  }
  const nextById = new Map(next.map((row) => [row.id, row]));
  const changed = previous.filter((row) => nextById.get(row.id)?.threshold !== row.threshold);
  const invalidStructure = previous.length !== next.length || previous.some((row) => {
    const match = nextById.get(row.id);
    return !match || row.metricId !== match.metricId || row.op !== match.op || row.unit !== match.unit;
  });
  if (invalidStructure || changed.length !== 1) {
    throw fail("DIFF_NOT_SINGLE_THRESHOLD", "差分仅允许修改一个原有条件的阈值");
  }

  const before = screen(base, snapshot, { runId: base.runId, executedAt: base.executedAt });
  if (before.digest !== base.digest) throw fail("DIFF_NOT_REPRODUCIBLE", "原规则的判定和证据无法精确复算");
  const after = screen(confirmed, snapshot, identity);
  const { id: changedConditionId, threshold: beforeThreshold } = changed[0];
  const afterThreshold = nextById.get(changedConditionId)!.threshold;
  const result: StrategyDiff = {
    baseRunId: base.runId, after: after.result, snapshot: snapshot.ref, changedConditionId, beforeThreshold, afterThreshold,
    beforeCounts: before.result.counts,
    rows: after.result.stocks.map((stock, i) => ({
      code: stock.stock.code, before: before.result.stocks[i].verdict, after: stock.verdict,
      beforeCondition: before.result.stocks[i].conditions.find((row) => row.conditionId === changedConditionId)!,
      afterCondition: stock.conditions.find((row) => row.conditionId === changedConditionId)!,
      remainingBlockers: stock.conditions.filter((row) => row.conditionId !== changedConditionId && row.verdict !== "pass"),
    })),
  };
  return { result, after };
}

export function diffChanges({ rows }: StrategyDiff) {
  const codes = (state: StockResult["verdict"], direction: "enter" | "leave") => {
    const other = direction === "enter" ? "before" : "after";
    const target = direction === "enter" ? "after" : "before";
    return rows.filter((row) => row[target] === state && row[other] !== state).map(({ code }) => code);
  };
  return {
    added: codes("included", "enter"), removed: codes("included", "leave"),
    enteredPending: codes("pending", "enter"), leftPending: codes("pending", "leave"),
  };
}
