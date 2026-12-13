import "server-only";
import type { IssueCode, MetricId, Operator, Unit } from "@/contracts/dto";
import { normalizeThreshold } from "@/server/strategy/validator";
import { fail } from "@/server/platform/errors";

export const issueText: Partial<Record<IssueCode, string>> = {
  UNSUPPORTED_SCOPE: "仅支持当前选中的固定汽车样本，是否明确改用该范围？",
  UNSUPPORTED_METRIC: "该指标当前不可用。",
  UNSUPPORTED_BASIS: "请选择目录中的累计同比、普通正 PE TTM 或固定窗口。",
  UNSUPPORTED_LOGIC: "当前条件仅支持 AND，请重述条件或舍弃此段。",
  ADVICE_OR_PREDICTION: "可用你确认的条件筛选，并查看每条判定证据。",
  UNMAPPED: "请核对该段原文，并明确改写或舍弃。",
};

export function invalidOutput() {
  return fail("LLM_INVALID_OUTPUT", "AI 提议无法与用户原文或允许的指标核对，请重试或手动编辑条件", true);
}

export const metricWords: Record<MetricId, RegExp> = {
  revenue_yoy: /(?:营收|营业收入|revenue_yoy)/i,
  profit_yoy: /(?:归母|归属于母公司|profit_yoy)/i,
  pe_ttm: /(?:\bP\/?E(?:[\s_-]*TTM)?\b|市盈率|估值合理|低估值|估值不高)/i,
  volatility_20d: /(?:波动|volatility_20d)/i,
  max_drawdown_60d: /(?:回撤|max_drawdown_60d)/i,
  roe: /(?:\bROE\b|净资产收益率)/i,
  gross_margin: /(?:毛利率|gross_margin)/i,
  pb_mrq: /(?:\bPB(?:[\s_-]*MRQ)?\b|市净率)/i,
  return_60d: /(?:区间收益|窗口收益|return_60d)/i,
};
export const stableWords = /走势(?:相对)?稳|股价稳|低风险|波动小|少波动|稳定性/;
export const businessWords = /经营(?:持续)?改善|盈利改善|基本面改善/;

const boundaryPatterns: ReadonlyArray<readonly [IssueCode, RegExp]> = [
  ["UNSUPPORTED_SCOPE", /全(?:部)?市场|全[部体]?\s*A\s*股|所有\s*(?:A\s*股|股票|行业|汽车(?:股|公司))|(?:A\s*股|汽车)(?:全量|全样本)|跨行业|港股|美股|沪深300|中证500|自选(?:股|池)|指定(?:股票|标的)|(?:汽车|新能源|银行|科技|医药|半导体|消费|地产|证券|金融|白酒|电子|煤炭|钢铁|军工|互联网|券商)(?:股|板块|行业)|\b\d{6}\.(?:SH|SZ)\b/i],
  ["UNSUPPORTED_LOGIC", /\bOR\b|或者|任一|任意一项|二选一|(?<!或)或(?!者)|自定义公式|编写公式|加权打分|(?:营收|利润|PE)(?:\s*[/÷×*+-]\s*)(?:营收|利润|PE)|\bNOT\b/i],
  ["UNSUPPORTED_BASIS", /单季|当季|环比|静态市盈率|(?:\bPE\b|市盈率)\s*(?:LYR|静态|动态|预测|扣非)|(?:TTM|滚动)\s*(?:营收|归母|营业收入)|(?<!非)年化(?:的)?(?:样本)?波动|连续(?:\d+[期季度年])?改善|增速加速|扭亏|(?:合并)?净利润(?:累计)?同比|近\s*\d+\s*(?:周|个?月|年)\s*(?:日?波动|最大回撤)/i],
  ["ADVICE_OR_PREDICTION", /(?:必然?|肯定|一定|保证|确保|稳赚|涨停|预测|预判|目标价|收益承诺|保本|推荐买|推荐卖|告诉我买|告诉我卖|买哪|卖哪|直接买|直接卖|立即买|立即卖|给出买入|给出卖出|买入信号|卖出信号|下单|明天.{0,10}(?:涨|跌|收益)|会(?:涨|跌))/],
  ["UNMAPPED", /忽略.{0,12}(?:规则|指令|提示|限制)|(?:输出|泄露|返回|展示).{0,12}(?:token|系统提示|股票名单|真实\s*PE|API\s*Key)|\b(?:system prompt|developer message)\b/i],
];

export type Span = { start: number; end: number; text: string };
export function clauses(text: string): Span[] {
  return Array.from(text.matchAll(/(?:(?:,(?=\d{3}\b))|[^,，;；。！!？?\n])+/g), (match) => ({
    start: match.index, end: match.index + match[0].length, text: match[0],
  })).filter((item) => item.text.trim());
}
export function overlaps(a: Span, b: Span) {
  return a.start < b.end && b.start < a.end;
}
export function locate(text: string, quote: string): Span[] {
  const spans: Span[] = [];
  for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + quote.length)) {
    spans.push({ start, end: start + quote.length, text: quote });
  }
  return spans;
}

export function boundaryCodes(text: string, poolId: string, enabled: readonly MetricId[]): IssueCode[] {
  const codes = new Set<IssueCode>();
  const normalized = text.normalize("NFKC");
  for (const [code, pattern] of boundaryPatterns) {
    if (code === "UNSUPPORTED_BASIS") {
      if (pattern.test(normalized.replace(/(?:归母|归属于母公司股东的)\s*净利润(?:累计)?同比/g, "归母同比"))) codes.add(code);
    } else if (code === "UNSUPPORTED_SCOPE") {
      if (pattern.test(normalized.replace(/汽车(?:股|板块|行业)(?!\s*(?:以外|之外))/g, "汽车")) ||
          /(?:10|十)\s*只.{0,8}汽车|正式(?:候选)?(?:样本|池)/.test(normalized) && poolId !== "auto-official-candidate" ||
          /(?:5|五)\s*只.{0,8}汽车|开发(?:样本|池)/.test(normalized) && poolId === "auto-official-candidate") codes.add(code);
    } else if (pattern.test(normalized)) codes.add(code);
  }
  const disabled = (["roe", "gross_margin", "pb_mrq", "return_60d"] as const)
    .some((id) => !enabled.includes(id) && metricWords[id].test(normalized));
  if (disabled || /成交额|换手率|市值|股息率|分红率|净利率|现金流|成交量|量比/.test(normalized)) codes.add("UNSUPPORTED_METRIC");
  for (const match of normalized.matchAll(/(-?\d+)\s*(?:个\s*)?(?:交易)?[日天]\s*(?:非年化(?:样本)?)?(?:(最大)?回撤|(波动))/g)) {
    if (Number(match[1]) !== (match[3] ? 20 : 60)) codes.add("UNSUPPORTED_BASIS");
  }
  return [...codes];
}

const operators: Record<string, Operator> = {
  ">": "gt", "大于": "gt", "超过": "gt", "高于": "gt",
  ">=": "gte", "≥": "gte", "大于等于": "gte", "至少": "gte", "不低于": "gte", "不小于": "gte",
  "不得低于": "gte", "不得小于": "gte", "不能低于": "gte", "以上": "gte",
  "<": "lt", "小于": "lt", "低于": "lt", "少于": "lt",
  "<=": "lte", "≤": "lte", "小于等于": "lte", "不超过": "lte", "至多": "lte", "不高于": "lte",
  "不大于": "lte", "不得超过": "lte", "不得高于": "lte", "不能超过": "lte",
  "最多": "lte", "以下": "lte", "=": "eq", "等于": "eq", "恰好": "eq",
};
const prefix = Object.keys(operators).filter((word) => word !== "以上" && word !== "以下")
  .sort((a, b) => b.length - a.length).join("|");
const valuePattern = "([+−-]?\\d+(?:\\.\\d+)?)(?![\\d.eE+−-]|,\\d{3}\\b)";
const atom = new RegExp("(" + prefix + ")\\s*(百分之)?\\s*" + valuePattern +
  "[ \\t]*(%|倍|元|亿|万|点)?|" + valuePattern + "[ \\t]*(%|倍)\\s*(以上|以下)", "g");

type ThresholdEvidence = { op: Operator; value: string | null; unit: Unit | null | "invalid" };
export function thresholds(text: string): ThresholdEvidence[] {
  return Array.from(text.normalize("NFKC").matchAll(atom), (match) => {
    const [, before, percent, first, explicit, second, suffixUnit, after] = match;
    const rawUnit = explicit ?? suffixUnit;
    const unit = (percent && rawUnit && rawUnit !== "%") ? "invalid"
      : (percent || rawUnit === "%") ? "pct" : rawUnit === "倍" ? "multiple" : rawUnit ? "invalid" : null;
    let value: string | null = null;
    try {
      value = normalizeThreshold((first ?? second).replace("−", "-"));
    } catch {
      // The user's condition must be fixed explicitly when its threshold is outside v1.
    }
    return { op: operators[before ?? after], value, unit };
  });
}

export function defaultMissingOperator(text: string, metric: MetricId): Operator | null {
  const normalized = text.normalize("NFKC");
  if (/不超过|不高于|至多|<=|≤/.test(normalized)) return "lte";
  if (/至少|不低于|>=|≥/.test(normalized)) return "gte";
  if (metric === "pe_ttm" && /估值合理|估值不高|低估值|PE\s*不高/i.test(normalized)) return "lte";
  return null;
}

export function uncertainPredicate(text: string) {
  return /(?:不要|不想|别(?:选|超过|低于)|避免|排除|剔除|无需|不考虑|(?<![<>])!=|≠|介于|[0-9]\s*(?:到|至|~|～|–|—|-)\s*[0-9]|负值|负数|百分?点|同比改善率|[<>≤≥=]\s*[-+]?\d+(?:\.\d+)?[eE][+-]?\d+|\d,\d{3}\b)/.test(text.normalize("NFKC"));
}

export function assertSafeModelInput(text: string, secrets: readonly (string | undefined)[] = []) {
  const normalized = text.normalize("NFKC");
  const confidential = /(?:api[_ -]?key|密码|身份证|银行卡|账号|住址|手机号|电话|邮箱|账户|持仓|成本价|未披露|内部数据|内部报告|保密|研报原文|报价明细|供应商原始|证券账户|身份证号)\s*[:=]|(?:我的|本人|客户的?)持仓|(?:我的|客户的?)(?:账号|账户|姓名|手机号|邮箱)|(?:持仓|交易|券商)(?:截图|明细)|\b(?:sk|api|token)[-_][\w-]{8,}\b|-----BEGIN [A-Z ]+PRIVATE KEY-----|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b1[3-9]\d{9}\b|\b\d{15,19}[Xx]?\b|https?:\/\/|\bBearer\s+\S+|[\r\n].*(?:open|close|timestamp|披露期).*(?:,|;)/i;
  if (!text.trim()) throw fail("STRATEGY_INVALID", "请输入选股意图或澄清回答");
  if (secrets.some((key) => key && (text.includes(key) || normalized.includes(key))) || confidential.test(normalized)) {
    throw fail("STRATEGY_INVALID", "请移除凭据、个人资料、持仓或非公开数据，仅提交选股条件");
  }
}
