import { isCanonicalThreshold, normalizeDecimalInput } from "@/contracts/decimal";
import type {
  ExecutedRule, FinancialSnapshot, FragmentDecision, Issue, PoolRef, SnapshotRef, Strategy, StrategyCondition, UserIntent,
} from "@/contracts/dto";

export type Draft = {
  strategy: Strategy;
  thresholds: Record<string, string>;
  source: "manual" | "proposal" | "saved";
  intent?: UserIntent;
};

export function createDraft(strategy: Strategy, source: Draft["source"], intent?: UserIntent): Draft {
  return {
    strategy, source, intent,
    thresholds: Object.fromEntries(strategy.conditions.map(({ id, threshold }) => [id, threshold ?? ""])),
  };
}

export function emptyDraft(universe: PoolRef, metricVersion: string): Draft {
  return createDraft({ id: crypto.randomUUID(), revision: 1, logical: "and", universe, metricVersion, conditions: [] }, "manual");
}

export function editDraft(
  draft: Draft, conditions: StrategyCondition[], thresholds = draft.thresholds, decisions?: FragmentDecision[],
): Draft {
  const intent = draft.strategy.intent;
  const mapped = decisions ?? intent?.decisions.flatMap((decision) => {
    if (decision.action === "discard") return [decision];
    const conditionIds = decision.conditionIds.filter((id) => conditions.some((row) => row.id === id && row.fragmentId === decision.fragmentId));
    return conditionIds.length ? [{ ...decision, conditionIds }] : [];
  });
  return {
    ...draft, thresholds,
    strategy: {
      ...draft.strategy, revision: draft.strategy.revision + 1, conditions,
      ...(intent && { intent: { ...intent, decisions: mapped ?? [] } }),
    },
  };
}

export function draftIssues(draft: Draft): Issue[] {
  if (!draft.strategy.conditions.length) return [{ code: "EMPTY_STRATEGY", message: "请至少添加一条筛选条件。" }];
  const issues: Issue[] = draft.strategy.conditions.flatMap((row) => {
    const text = draft.thresholds[row.id]?.trim();
    if (!text || !row.threshold || !row.op) {
      return [{ code: "INVALID_THRESHOLD", message: text ? "请输入规范数字，最多保留 12 位小数。" : "请填写比较符和阈值。", conditionIds: [row.id] }];
    }
    return [];
  });
  for (const fragment of draft.intent?.fragments ?? []) {
    if (!draft.strategy.intent?.decisions.some((decision) => decision.fragmentId === fragment.id)) {
      issues.push({ code: "INTENT_UNRESOLVED", message: "请处理原词「" + fragment.text + "」。", fragmentId: fragment.id });
    }
  }
  return issues;
}

export function thresholdFromText(text: string) {
  try {
    const canonical = normalizeDecimalInput(text.trim());
    return isCanonicalThreshold(canonical) ? canonical : null;
  } catch {
    return null;
  }
}

export function unlinkCondition(row: StrategyCondition): StrategyCondition {
  const next = { ...row };
  delete next.fragmentId;
  return next;
}

export function samePool(a: PoolRef, b: PoolRef) {
  return a.id === b.id && a.version === b.version;
}

export function sameSnapshot(a: SnapshotRef, b: SnapshotRef) {
  return a.id === b.id && a.hash === b.hash;
}

export function snapshotReady(snapshot: FinancialSnapshot, now = Date.now()) {
  return snapshot.status === "ready" && snapshot.freshness !== "stale" &&
    (!snapshot.readableUntil || Date.parse(snapshot.readableUntil) > now);
}

export function atExpiry(expiresAt: string, callback: () => void) {
  const deadline = Date.parse(expiresAt);
  function schedule(): number {
    return window.setTimeout(() => {
      if (Date.now() >= deadline) callback();
      else timer = schedule();
    }, Math.max(0, Math.min(deadline - Date.now(), 2_147_483_647)));
  }
  let timer = schedule();
  return () => window.clearTimeout(timer);
}

function structurallyEqual(before: ExecutedRule, after: Strategy) {
  if (!samePool(before.universe, after.universe) || before.metricVersion !== after.metricVersion ||
      before.conditions.length !== after.conditions.length) return false;
  return before.conditions.every((row) => after.conditions.some((next) =>
    row.id === next.id && row.metricId === next.metricId && row.op === next.op && row.unit === next.unit));
}

export function changedThresholds(before: ExecutedRule, after: Strategy) {
  if (!structurallyEqual(before, after)) return null;
  return after.conditions.filter((row) => row.threshold !== before.conditions.find((previous) => previous.id === row.id)?.threshold);
}
