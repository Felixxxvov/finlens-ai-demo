import type { ConditionEvaluation, Reason } from "@/contracts/dto";

export const reasonText = {
  THRESHOLD_MET: "达到所设条件",
  THRESHOLD_NOT_MET: "未达到所设条件",
  PE_NON_POSITIVE: "已核实估值非正，普通正市盈率条件不通过",
  PB_NON_POSITIVE: "已核实市净率非正，普通正市净率不适用",
  BASE_NEGATIVE: "上年同期累计金额为负，普通同比不适用",
  BASE_ZERO: "上年同期累计金额为零，普通同比不适用",
  REVENUE_NON_POSITIVE: "营业收入非正，指标不适用",
  PROFIT_TO_LOSS: "归母净利润由盈转亏",
  MISSING_FIELD: "来源未提供所需字段",
  MISSING_BAR: "交易日历中有开市日缺少日线",
  SUSPENDED: "所需行情窗口内有已证实的停牌日",
  WINDOW_SHORT: "交易日历覆盖不足以组成所需窗口",
  CONFLICT: "来源、数据口径或重复记录无法一致核对",
  STALE: "数据日期早于要求的时点",
  TRANSPORT_ERROR: "所需数据域未成功取回",
  INVALID_VALUE: "原始单位、字段状态或数值无效",
  TIME_UNVERIFIED: "无法核实数据适用的时间",
  INTERIOR_GAP: "行情窗口中间存在缺口",
  EVIDENCE_RESTRICTED: "证据内容受读取授权限制",
  AUTHORIZATION_REQUIRED: "读取需要授权",
  SNAPSHOT_NOT_REPRODUCIBLE: "无法按原快照和版本复算",
  UPSTREAM_UNAVAILABLE: "数据源暂时无法提供数据",
} satisfies Record<Reason, string>;

export const formulaText = {
  revenue_yoy_v1: "100 ×（本期累计合并营业收入 ÷ 上年同期比较列累计合并营业收入 − 1）",
  profit_yoy_v1: "100 ×（本期累计归母净利润 ÷ 上年同期比较列累计归母净利润 − 1）",
  provider_pe_ttm_v1: "采用已核实估值交易日的供应商 PE TTM 原始倍数",
  sd_returns_20_v1: "用 21 个前复权收盘点计算 20 个相邻日收益率，取非年化样本标准差 × 100",
  drawdown_60_v1: "60 个连续交易日内，取 1 − 当日收盘价 ÷ 截至当日的最高收盘价 的最大值 × 100",
} as const;

export function explainCondition(row: ConditionEvaluation): string {
  const state = { pass: "通过", fail: "不通过", unknown: "待验证" }[row.verdict];
  return `${state}。${row.reasons.map((reason) => reasonText[reason]).join("。 ")}。`;
}
