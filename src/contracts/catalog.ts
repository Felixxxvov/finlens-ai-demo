import { MetricDefinitionSchema, type MetricDefinition, type RawState, type Reason } from "./dto";

export const METRIC_VERSION = "metrics-v1";
export const POOL_VERSION = "csi-931008-2026-09-30-v1";

const operators = ["gt", "gte", "lt", "lte", "eq"] as const;
const unbounded = { min: null, max: null, minInclusive: false, maxInclusive: false };
const positive = { ...unbounded, min: "0" };
const nonNegative = { ...positive, minInclusive: true };

const definitions: Array<Pick<MetricDefinition, "id" | "label" | "priority" | "unit" | "basisId" | "formulaId" | "domain">> = [
  { id: "revenue_yoy", label: "合并营业收入累计同比", priority: "P0", unit: "pct",
    basisId: "consolidated_revenue_ytd", formulaId: "revenue_yoy_v1", domain: unbounded },
  { id: "profit_yoy", label: "归母净利润累计同比", priority: "P0", unit: "pct",
    basisId: "parent_profit_ytd", formulaId: "profit_yoy_v1", domain: unbounded },
  { id: "pe_ttm", label: "普通正 PE TTM", priority: "P0", unit: "multiple",
    basisId: "positive_pe_ttm_eod", formulaId: "provider_pe_ttm_v1", domain: positive },
  { id: "volatility_20d", label: "20 日非年化样本波动率", priority: "P0", unit: "pct",
    basisId: "forward_close_21", formulaId: "sd_returns_20_v1", domain: nonNegative },
  { id: "max_drawdown_60d", label: "60 交易日最大回撤幅度", priority: "P0", unit: "pct",
    basisId: "forward_close_60_strict", formulaId: "drawdown_60_v1", domain: { ...nonNegative, max: "100" } },
  { id: "roe", label: "加权平均净资产收益率", priority: "P1", unit: "pct",
    basisId: "weighted_roe_ytd", formulaId: "provider_weighted_roe_v1", domain: unbounded },
  { id: "gross_margin", label: "合并累计销售毛利率", priority: "P1", unit: "pct",
    basisId: "consolidated_margin_ytd", formulaId: "gross_margin_v1", domain: { ...unbounded, max: "100", maxInclusive: true } },
  { id: "pb_mrq", label: "正 PB MRQ", priority: "P1", unit: "multiple",
    basisId: "positive_pb_mrq_eod", formulaId: "provider_pb_mrq_v1", domain: positive },
  { id: "return_60d", label: "60 交易日窗口首尾收益", priority: "P1", unit: "pct",
    basisId: "forward_close_60_ends", formulaId: "return_60_v1", domain: { ...unbounded, min: "-100" } },
];

export const metricCatalog = MetricDefinitionSchema.array().parse(definitions.map((definition) => ({
  ...definition,
  enabled: definition.priority === "P0",
  operators,
  displayDecimals: 2,
})));

export const rawStateFallbackReason = {
  missing: "MISSING_FIELD",
  suspended: "SUSPENDED",
  conflict: "CONFLICT",
  stale: "STALE",
  transport_error: "TRANSPORT_ERROR",
  invalid: "INVALID_VALUE",
  insufficient_window: "WINDOW_SHORT",
  unverified_time: "TIME_UNVERIFIED",
} as const satisfies Record<Exclude<RawState, "available">, Reason>;
