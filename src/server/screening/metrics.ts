import { metricCatalog, rawStateFallbackReason } from "@/contracts/catalog";
import { FinanceDecimal, formatDisplayValue, toCanonicalDecimal, toComparisonValue } from "@/contracts/decimal";
import type { MetricEvidence, MetricId, RawInput, RawState, RawUnit, Reason, SourceRef } from "@/contracts/dto";
import { chinaMidnight, DAY_IN_MS } from "@/server/data/market-time";
import { checkRawInput } from "@/server/data/raw-input";
import type { Snapshot } from "@/server/data/snapshot";

export type StockInput = Snapshot["body"]["stocks"][number];
type MetricReading = Omit<MetricEvidence, "id" | "snapshot" | "code" | "metricId" | "unit" | "basisId" | "formulaId" | "visibility">;

const unavailable = { calculated: null, comparisonValue: null, display: null };
const rawStateOrder: Exclude<RawState, "available">[] = [
  "conflict", "suspended", "stale", "unverified_time", "transport_error", "invalid", "missing", "insufficient_window",
];

function sourceList(inputs: readonly RawInput[], extra: readonly SourceRef[]) {
  return [...new Map([...inputs.map(({ source }) => source), ...extra]
    .map((item) => [JSON.stringify(item), item])).values()].slice(0, 10);
}

function rawFailure(input: RawInput): Reason | undefined {
  return input.state === "available" ? undefined : input.reason ?? rawStateFallbackReason[input.state];
}

function unavailableReading(inputs: RawInput[], extras: SourceRef[] = [], short = false): MetricReading {
  const reasons = new Set(inputs.map(rawFailure).filter((reason) => reason !== undefined));
  if (short) reasons.add("WINDOW_SHORT");
  const sourceState = rawStateOrder.find((state) => inputs.some((input) => input.state === state)) ??
    (short ? "insufficient_window" : "missing");
  return {
    ...unavailable, sourceState, applicability: "undetermined", reasons: [...reasons].slice(0, 10),
    sources: sourceList(inputs, extras), inputs,
  };
}

function values(metricId: MetricId, raw: string, inputs: RawInput[], extras: SourceRef[], reasons: Reason[] = []): MetricReading {
  const definition = metricCatalog.find(({ id }) => id === metricId)!;
  return {
    sourceState: "available", applicability: "applicable", reasons, inputs, sources: sourceList(inputs, extras),
    calculated: raw, comparisonValue: toComparisonValue(raw, definition.domain),
    display: formatDisplayValue(raw, definition.displayDecimals),
  };
}

function computed(metricId: MetricId, calculate: () => InstanceType<typeof FinanceDecimal>, inputs: RawInput[], extras: SourceRef[], reasons?: Reason[]): MetricReading {
  try {
    return values(metricId, toCanonicalDecimal(calculate()), inputs, extras, reasons);
  } catch (error) {
    // The wire format bounds both tiny and large values. Keep the original inputs for authorized inspection.
    if (!(error instanceof RangeError) && !(error instanceof Error && error.name === "ZodError")) throw error;
    return { ...unavailableReading(inputs, extras), sourceState: "invalid", reasons: ["INVALID_VALUE"] };
  }
}

function finance(metricId: "revenue_yoy" | "profit_yoy", data: StockInput["revenue"], cutoff: string): MetricReading {
  const inputs = data.inputs.map((input) => checkRawInput(input));
  const extra = data.corroboration ? [data.corroboration] : [];
  const [current, prior] = inputs;
  if (inputs.some(rawFailure)) return { ...unavailableReading(inputs, extra), financial: data.timing };
  const { periodEnd, comparisonPeriodEnd, disclosedAt, disclosedDate } = data.timing;
  const expectedPrior = `${Number(periodEnd.slice(0, 4)) - 1}${periodEnd.slice(4)}`;
  if (current.unit !== "CNY" || prior.unit !== "CNY" || current.date !== periodEnd ||
    prior.date !== expectedPrior || comparisonPeriodEnd !== expectedPrior) {
    const conflicted = inputs.map((input) => ({ ...input, state: "conflict", reason: "CONFLICT" } as const));
    return { ...unavailableReading(conflicted, extra), financial: data.timing };
  }
  const effectiveAt = disclosedAt ? Date.parse(disclosedAt) : disclosedDate ? chinaMidnight(disclosedDate) + DAY_IN_MS : NaN;
  if (!Number.isFinite(effectiveAt) || effectiveAt < chinaMidnight(periodEnd) || effectiveAt > Date.parse(cutoff)) {
    const unverified = inputs.map((input) => ({
      ...input, rawValue: null, rawText: undefined, state: "unverified_time", reason: "TIME_UNVERIFIED",
    } as const));
    return { ...unavailableReading(unverified, extra), financial: data.timing };
  }
  const actual = new FinanceDecimal(current.rawValue!);
  const base = new FinanceDecimal(prior.rawValue!);
  if (base.lte(0)) {
    return {
      ...unavailable, sourceState: "available", applicability: "not_applicable", inputs,
      reasons: [base.isZero() ? "BASE_ZERO" : "BASE_NEGATIVE"], sources: sourceList(inputs, extra), financial: data.timing,
    };
  }
  const financial = metricId === "profit_yoy" && actual.lt(0) ? ["PROFIT_TO_LOSS"] as const : [];
  return {
    ...computed(metricId, () => actual.div(base).minus(1).times(100), inputs, extra, [...financial]),
    financial: data.timing,
  };
}

function valuation(data: StockInput, { quoteDate: expectedDate, dataLabel }: Snapshot["body"]["manifest"]): MetricReading {
  const pe = checkRawInput(data.pe, "multiple");
  const { peAsOf: providerAsOf, peDateSource } = data;
  const extra = peDateSource ? [peDateSource] : [];
  if (rawFailure(pe)) return { ...unavailableReading([pe], extra), providerAsOf, quoteDate: pe.date };
  const hasDateProof = pe.payloadHash && peDateSource && peDateSource.provider !== "fixture";
  if (pe.date !== expectedDate || (dataLabel !== "fixture" && !hasDateProof)) {
    return { ...unavailableReading([{ ...pe, state: "unverified_time", reason: "TIME_UNVERIFIED" }], extra), providerAsOf };
  }
  if (new FinanceDecimal(pe.rawValue!).lte(0)) {
    return {
      calculated: pe.rawValue, comparisonValue: null, display: formatDisplayValue(pe.rawValue!),
      sourceState: "available", applicability: "not_applicable", reasons: ["PE_NON_POSITIVE"],
      inputs: [pe], sources: sourceList([pe], extra), quoteDate: pe.date, providerAsOf,
    };
  }
  return { ...values("pe_ttm", pe.rawValue!, [pe], extra), quoteDate: pe.date, providerAsOf };
}

function sampleVolatility(closes: InstanceType<typeof FinanceDecimal>[]) {
  const returns = closes.slice(1).map((close, i) => close.div(closes[i]).minus(1));
  const mean = returns.reduce((sum, value) => sum.plus(value), new FinanceDecimal(0)).div(20);
  return returns.reduce((sum, value) => sum.plus(value.minus(mean).pow(2)), new FinanceDecimal(0)).div(19).sqrt().times(100);
}

function drawdown(closes: InstanceType<typeof FinanceDecimal>[]) {
  let peak = closes[0];
  let maximum = new FinanceDecimal(0);
  for (const close of closes) {
    if (close.gt(peak)) peak = close;
    const depth = new FinanceDecimal(1).minus(close.div(peak));
    if (depth.gt(maximum)) maximum = depth;
  }
  return maximum.times(100);
}

function validBarInput(raw: RawInput, unit: RawUnit): RawInput {
  const input = checkRawInput(raw, unit);
  return input.state === "available" && new FinanceDecimal(input.rawValue!).lte(0)
    ? { ...input, state: "invalid", reason: "INVALID_VALUE" } : input;
}

function price(metricId: "volatility_20d" | "max_drawdown_60d", data: StockInput, snapshot: Snapshot): MetricReading {
  const expectedPoints = metricId === "volatility_20d" ? 21 : 60;
  const { calendar, manifest, calendarSource } = snapshot.body;
  const days = calendar.slice(-expectedPoints);
  const bars = data.bars.slice(-expectedPoints);
  const points = bars.map(({ close, volume }) => [validBarInput(close, "CNY_per_share"), validBarInput(volume, "shares")]);
  const inputs = points.flat();
  const validPoints = points.filter((point) => !point.some(rawFailure)).length;
  const window = {
    start: days[0], end: manifest.quoteDate, expectedPoints, validPoints, adjustmentVersion: manifest.adjustmentVersion,
  };
  const extras = [calendarSource, ...bars.flatMap(({ suspensionSource }) => suspensionSource ? [suspensionSource] : [])];
  if (validPoints !== expectedPoints) {
    return { ...unavailableReading(inputs, extras, days.length < expectedPoints), window, quoteDate: manifest.quoteDate };
  }
  const closes = points.map(([close]) => new FinanceDecimal(close.rawValue!));
  const calculate = metricId === "volatility_20d" ? sampleVolatility : drawdown;
  return { ...computed(metricId, () => calculate(closes), inputs, extras), window, quoteDate: manifest.quoteDate };
}

export function metricEvidence(metricId: MetricId, data: StockInput, snapshot: Snapshot): MetricEvidence {
  let reading: MetricReading;
  switch (metricId) {
    case "revenue_yoy": reading = finance(metricId, data.revenue, snapshot.body.manifest.disclosureCutoff); break;
    case "profit_yoy": reading = finance(metricId, data.profit, snapshot.body.manifest.disclosureCutoff); break;
    case "pe_ttm": reading = valuation(data, snapshot.body.manifest); break;
    case "volatility_20d":
    case "max_drawdown_60d": reading = price(metricId, data, snapshot); break;
    default: throw new RangeError("Inactive metric");
  }
  const { unit, basisId, formulaId } = metricCatalog.find(({ id }) => id === metricId)!;
  return {
    ...reading, id: `${data.code}-${metricId}`, snapshot: snapshot.ref, code: data.code,
    metricId, unit, basisId, formulaId, visibility: "values",
  };
}
