import "server-only";
import { type ValidationData } from "@/contracts/api";
import { FinanceDecimal, isCanonicalThreshold, normalizeDecimalInput } from "@/contracts/decimal";
import {
  ExecutedRuleSchema, StrategySchema, type ExecutedRule, type Issue, type MetricDefinition,
  type PoolRef, type Strategy, type StrategyCondition, type UserIntent,
} from "@/contracts/dto";
import { requestFingerprint } from "@/server/platform/idempotency";

export type StrategyCatalog = {
  metricVersion: string;
  metrics: readonly MetricDefinition[];
  universes: readonly PoolRef[];
  currentIntent?: UserIntent;
};

export function samePool(a: PoolRef, b: PoolRef): boolean {
  return a.id === b.id && a.version === b.version;
}

export function normalizeThreshold(text: string): string {
  const canonical = normalizeDecimalInput(text.trim());
  if (!isCanonicalThreshold(canonical)) throw new RangeError("Threshold outside the v1 range");
  return canonical;
}

const tick = new FinanceDecimal("0.000000000001");
type Bound = { value: InstanceType<typeof FinanceDecimal>; ids: string[] };

function intervalIssue(metric: MetricDefinition, conditions: StrategyCondition[]): Issue | undefined {
  const { domain } = metric;
  let low: Bound | undefined = domain.min === null ? undefined : {
    value: new FinanceDecimal(domain.min), ids: [],
  };
  let high: Bound | undefined = domain.max === null ? undefined : { value: new FinanceDecimal(domain.max), ids: [] };
  if (low && !domain.minInclusive) low.value = low.value.plus(tick);
  if (high && !domain.maxInclusive) high.value = high.value.minus(tick);
  for (const condition of conditions) {
    const value = new FinanceDecimal(condition.threshold!);
    if (condition.op === "gt" || condition.op === "gte" || condition.op === "eq") {
      const min = condition.op === "gt" ? value.plus(tick) : value;
      if (!low || min.gt(low.value)) low = { value: min, ids: [condition.id] };
      else if (min.eq(low.value)) low.ids.push(condition.id);
    }
    if (condition.op === "lt" || condition.op === "lte" || condition.op === "eq") {
      const max = condition.op === "lt" ? value.minus(tick) : value;
      if (!high || max.lt(high.value)) high = { value: max, ids: [condition.id] };
      else if (max.eq(high.value)) high.ids.push(condition.id);
    }
  }
  if (low && high && low.value.gt(high.value)) {
    const conditionIds = [...new Set([...low.ids, ...high.ids])].sort();
    return { code: "CONFLICTING_CONDITIONS", message: `${metric.label}的条件与定义域没有共同可比较值`, conditionIds };
  }
}

function intentIssues(strategy: Strategy, intent: UserIntent | undefined): Issue[] {
  const link = strategy.intent;
  const unresolved = (message: string, fragmentId?: string): Issue => ({ code: "INTENT_UNRESOLVED", message, fragmentId });
  if (!link && !intent && strategy.conditions.every((row) => !row.fragmentId)) return [];
  if (!link || !intent || link.id !== intent.id || link.revision !== intent.revision) {
    return [unresolved("请提交当前意图版本及其片段处置")];
  }
  if (intent.draft && !samePool(intent.draft.universe, strategy.universe)) {
    return [unresolved("策略样本范围与当前意图不一致，请重新解析")];
  }

  const fragments = new Map(intent.fragments.map((part) => [part.id, part]));
  const rows = new Map(strategy.conditions.map((row) => [row.id, row]));
  const decisions = new Map(link.decisions.map((item) => [item.fragmentId, item]));
  const issues: Issue[] = [];
  if (decisions.size !== link.decisions.length || link.decisions.some((item) => !fragments.has(item.fragmentId))) {
    issues.push(unresolved("片段处置重复或引用未知片段"));
  }
  for (const part of intent.fragments) {
    const decision = decisions.get(part.id);
    const linked = strategy.conditions.filter((row) => row.fragmentId === part.id);
    if (decision?.action === "discard" && !decision.conditionIds.length && !linked.length) continue;
    const mapped = decision?.action === "map" && decision.conditionIds.length > 0 &&
      new Set(decision.conditionIds).size === decision.conditionIds.length &&
      linked.length === decision.conditionIds.length &&
      decision.conditionIds.every((id) => rows.get(id)?.fragmentId === part.id);
    if (!mapped || part.state === "unsupported" ||
        (part.state === "needs_input" && part.issueCode !== "MISSING_THRESHOLD")) {
      issues.push(unresolved("请先解决此片段，或明确舍弃并移除其关联条件", part.id));
    }
  }
  for (const row of strategy.conditions) {
    if (row.fragmentId && !fragments.has(row.fragmentId)) {
      issues.push({ ...unresolved("条件引用未知意图片段"), conditionIds: [row.id] });
    }
  }
  return issues;
}

export function executedRule(strategy: Strategy): ExecutedRule {
  return ExecutedRuleSchema.parse({
    id: strategy.id, revision: strategy.revision, logical: strategy.logical,
    universe: strategy.universe, metricVersion: strategy.metricVersion,
    conditions: [...strategy.conditions].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(({ id, metricId, op, threshold, unit }) => ({ id, metricId, op, threshold, unit })),
  });
}

export function strategyFingerprint(strategy: Strategy): string {
  return requestFingerprint({
    ...strategy,
    conditions: [...strategy.conditions].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(({ id, metricId, op, threshold, unit, fragmentId }) => ({
        id, metricId, op, threshold, unit, fragmentId: fragmentId ?? null,
      })),
    intent: strategy.intent ? {
      ...strategy.intent,
      decisions: [...strategy.intent.decisions].sort((a, b) => (
        a.fragmentId < b.fragmentId ? -1 : a.fragmentId > b.fragmentId ? 1 : 0
      )).map((item) => ({ ...item, conditionIds: [...item.conditionIds].sort() })),
    } : null,
  });
}

export function validateStrategy(input: Strategy, catalog: StrategyCatalog): ValidationData {
  const parsed = StrategySchema.safeParse(input);
  if (!parsed.success) {
    const fieldCodes: Record<string, Issue["code"]> = {
      metricId: "INVALID_METRIC", unit: "INVALID_UNIT", op: "INVALID_OPERATOR",
      threshold: "INVALID_THRESHOLD", logical: "UNSUPPORTED_LOGIC",
    };
    return { valid: false, issues: parsed.error.issues.slice(0, 30).map((error) => ({
      code: fieldCodes[String(error.path.at(-1))] ?? "INTENT_UNRESOLVED",
      message: "规则字段不符合 v1 契约",
    })), ruleHash: null };
  }
  const strategy = parsed.data;
  const issues = intentIssues(strategy, catalog.currentIntent);
  if (strategy.metricVersion !== catalog.metricVersion ||
      !catalog.universes.some((pool) => samePool(pool, strategy.universe))) {
    issues.push({ code: "VERSION_MISMATCH", message: "样本池或指标目录已变更，请刷新" });
  }
  if (!strategy.conditions.length) issues.push({ code: "EMPTY_STRATEGY", message: "至少添加一条完整条件" });

  const seen = new Set<string>();
  const groups = new Map<string, { metric: MetricDefinition; conditions: StrategyCondition[] }>();
  for (const row of strategy.conditions) {
    const issue = (code: Issue["code"], message: string) => issues.push({ code, message, conditionIds: [row.id] });
    if (seen.has(row.id)) {
      issue("INVALID_METRIC", "条件 ID 重复，请重新添加该条件");
      continue;
    }
    seen.add(row.id);
    const metric = catalog.metrics.find((item) => item.id === row.metricId);
    if (!metric?.enabled) {
      issue("INVALID_METRIC", "当前目录未启用该指标");
      continue;
    }
    const previousCount = issues.length;
    if (row.unit !== metric.unit) issue("INVALID_UNIT", "单位与指标口径不一致");
    if (!row.op || !metric.operators.includes(row.op)) issue("INVALID_OPERATOR", "请选择该指标支持的比较符");
    if (row.threshold === null) issue("MISSING_THRESHOLD", "请填写阈值");
    else if (!isCanonicalThreshold(row.threshold)) issue("INVALID_THRESHOLD", "阈值绝对值须小于 10²⁰，且最多 12 位小数");
    if (issues.length !== previousCount) continue;
    const group = groups.get(metric.id) ?? { metric, conditions: [] };
    group.conditions.push(row);
    groups.set(metric.id, group);
  }
  for (const { metric, conditions } of groups.values()) {
    const issue = intervalIssue(metric, conditions);
    if (issue) issues.push(issue);
  }
  if (issues.length) return { valid: false, issues: issues.slice(0, 30), ruleHash: null };
  const { logical, universe, metricVersion, conditions } = executedRule(strategy);
  return { valid: true, issues: [], ruleHash: requestFingerprint({ logical, universe, metricVersion, conditions }) };
}
