import type { DataLabel, IssueCode, MetricId, Operator, RawState, RawUnit, Reason, SourceRef, StockVerdict, Verdict } from "@/contracts/dto";
import { demoDataNotice } from "@/contracts/demo-label";

export const operator: Record<Operator, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=" };
export const verdict: Record<Verdict, string> = { pass: "通过", fail: "不通过", unknown: "待验证" };
export const stockVerdict: Record<StockVerdict, string> = { included: "入选", excluded: "排除", pending: "待验证" };
export const dataLabel: Record<DataLabel, string> = {
  fixture: demoDataNotice, development_real: "真实数据 · 开发样本",
  authorized_real: "获授权真实数据", authorized_historical: "获授权历史数据",
};
export const provider: Record<SourceRef["provider"], string> = {
  fuyao: "扶摇", baostock: "BaoStock", issuer_filing: "公司公告",
  index_factsheet: "指数事实表", exchange_calendar: "交易所日历", fixture: "Fixture 合成数据",
};
export const units: Record<RawUnit, string> = {
  pct: "%", multiple: " 倍", ratio: "（比例）", CNY: " 元", CNY_per_share: " 元/股", shares: " 股",
};
export const metricShort: Record<MetricId, string> = {
  revenue_yoy: "营收累计同比", profit_yoy: "归母净利润累计同比", pe_ttm: "正 PE TTM",
  volatility_20d: "20 日波动率", max_drawdown_60d: "60 日最大回撤",
  roe: "加权 ROE", gross_margin: "销售毛利率", pb_mrq: "正 PB MRQ", return_60d: "60 日窗口收益",
};
export const basis: Partial<Record<string, string>> = {
  consolidated_revenue_ytd: "同一合并利润表的本年与上年同期累计营业收入",
  parent_profit_ytd: "本年与上年同期累计归母净利润",
  positive_pe_ttm_eod: "日末滚动 12 月口径，仅正 PE 参与比较",
  forward_close_21: "连续 21 个有效前复权收盘点，20 个日收益，非年化",
  forward_close_60_strict: "严格 60 个交易日的前复权收盘点，回撤以正幅度表示",
  weighted_roe_ytd: "披露的累计加权净资产收益率",
  consolidated_margin_ytd: "合并累计销售毛利率",
  positive_pb_mrq_eod: "最近报告期市净率，仅正值参与比较",
  forward_close_60_ends: "60 交易日前复权收盘首尾",
};
export const formula: Partial<Record<string, string>> = {
  revenue_yoy_v1: "（本期累计营收 ÷ 上年同期累计营收 − 1）× 100",
  profit_yoy_v1: "（本期累计归母净利润 ÷ 上年同期累计归母净利润 − 1）× 100",
  provider_pe_ttm_v1: "取经核验估值交易日的供应商正 PE TTM 原值",
  sd_returns_20_v1: "日收益 = 当日收盘 ÷ 前一日收盘 − 1；20 个日收益的样本标准差 × 100",
  drawdown_60_v1: "100 × max（1 − 当日收盘 ÷ 截至当日的滚动峰值）",
  provider_weighted_roe_v1: "取供应商或公告披露的累计加权 ROE",
  gross_margin_v1: "（累计营业收入 − 累计营业成本）÷ 累计营业收入 × 100",
  provider_pb_mrq_v1: "取经核验估值交易日的供应商正 PB MRQ 原值",
  return_60_v1: "（窗口末日收盘 ÷ 窗口首日收盘 − 1）× 100",
};
export const rawState: Record<RawState, string> = {
  available: "字段可用", missing: "缺失", suspended: "停牌", conflict: "数据冲突", stale: "已过期",
  transport_error: "接口失败", invalid: "原值无效", insufficient_window: "窗口不足", unverified_time: "时点未核实",
};
export const reason: Record<Reason, string> = {
  THRESHOLD_MET: "达到阈值", THRESHOLD_NOT_MET: "未达到阈值", PE_NON_POSITIVE: "普通 PE 不适用（原值非正）",
  PB_NON_POSITIVE: "普通 PB 不适用（原值非正）", BASE_NEGATIVE: "普通同比不适用（上年同期为负）",
  BASE_ZERO: "普通同比不适用（上年同期为零）", REVENUE_NON_POSITIVE: "营收非正",
  PROFIT_TO_LOSS: "由盈转亏", MISSING_FIELD: "字段缺失", MISSING_BAR: "缺少行情点", SUSPENDED: "已证实停牌",
  WINDOW_SHORT: "有效窗口不足", CONFLICT: "数据或口径冲突", STALE: "数据已过期", TRANSPORT_ERROR: "字段接口失败",
  INVALID_VALUE: "原值无效", TIME_UNVERIFIED: "数据时点未核实", INTERIOR_GAP: "窗口内存在断点",
  EVIDENCE_RESTRICTED: "证据可见性受限", AUTHORIZATION_REQUIRED: "需要数据授权",
  SNAPSHOT_NOT_REPRODUCIBLE: "快照不可复算", UPSTREAM_UNAVAILABLE: "上游数据不可用",
};
export const issueLabel: Partial<Record<IssueCode, string>> = {
  AMBIGUOUS_METRIC: "需核对指标口径", MISSING_THRESHOLD: "待补阈值", UNSUPPORTED_SCOPE: "超出当前样本范围",
  UNSUPPORTED_METRIC: "指标暂不支持", UNSUPPORTED_BASIS: "口径暂不支持", UNSUPPORTED_LOGIC: "当前仅支持 AND",
  ADVICE_OR_PREDICTION: "可改为由你确认的筛选偏好", UNMAPPED: "未映射至当前指标",
};

const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });
export const time = (value: string) => dateTime.format(new Date(value)) + "（北京时间）";
export const displayValue = (value: string | null, unit: RawUnit) => value === null ? "不可用" : value + units[unit];
