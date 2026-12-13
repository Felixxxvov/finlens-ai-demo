import type { ConditionEvaluation, MetricEvidence, ScreeningResult, StockResult, StrategyDiff } from "@/contracts/dto";
import type { ReadableSnapshot, SnapshotGrant } from "@/server/data/repository";
import type { AccessPolicy, AccessSubject } from "@/server/platform/access";

function comparison(row: ConditionEvaluation, grant: SnapshotGrant) {
  return grant.evidence === "values" ? row : { ...row, display: null };
}

export function projectStock(row: StockResult, grant: SnapshotGrant): StockResult {
  return { ...row, conditions: row.conditions.map((condition) => comparison(condition, grant)) };
}

export function projectEvidence(item: MetricEvidence, grant: SnapshotGrant, drilldown: boolean): MetricEvidence {
  const { inputs, sources, display, calculated, comparisonValue, financial, providerAsOf, quoteDate, window, ...core } = item;
  if (grant.evidence === "restricted") {
    return {
      ...core, visibility: "restricted", sources: [], display: null, calculated: null, comparisonValue: null,
      reasons: [...item.reasons, "EVIDENCE_RESTRICTED"],
    };
  }
  if (grant.evidence === "source_only") {
    return {
      ...core, visibility: "source_only", sources, display: null, calculated: null, comparisonValue: null,
      financial, providerAsOf, quoteDate, window,
    };
  }
  return {
    ...core, visibility: "values", sources, display, calculated, comparisonValue, financial, providerAsOf, quoteDate, window,
    ...(drilldown && grant.evidenceInputs ? { inputs } : {}),
  };
}

export async function projectResult(
  result: ScreeningResult, version: ReadableSnapshot, access: AccessPolicy, subject: AccessSubject, signal: AbortSignal,
) {
  const { metadata, grant } = version;
  const action = { runId: result.runId, snapshot: result.snapshot };
  const canSave = grant.saving !== "none" && await access.can(subject, { kind: "save_summary", ...action }, signal);
  const canLink = canSave && grant.saving === "summary_and_refs" &&
    await access.can(subject, { kind: "save_references", ...action }, signal);
  const { executedAt, dataLabel, counts, stocks } = result;
  return {
    ...result, stocks: stocks.map((stock) => projectStock(stock, grant)),
    saveProjection: canSave ? { executedAt, dataLabel, quoteDate: metadata.quoteDate, counts,
      ...(canLink ? { references: action } : {}) } : null,
  } satisfies ScreeningResult;
}

export function projectDiff(result: StrategyDiff, after: ScreeningResult, grant: SnapshotGrant): StrategyDiff {
  return {
    ...result, after, rows: result.rows.map((row) => ({ ...row,
      beforeCondition: comparison(row.beforeCondition, grant), afterCondition: comparison(row.afterCondition, grant),
      remainingBlockers: row.remainingBlockers.map((condition) => comparison(condition, grant)),
    })),
  };
}
