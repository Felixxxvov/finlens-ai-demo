import "server-only";
import { z } from "zod";
import { METRIC_VERSION } from "@/contracts/catalog";
import {
  CodeSchema, DateOnlySchema, DateTimeSchema, FinancialSnapshotSchema, FinancialTimingSchema,
  RawInputSchema, SourceRefSchema, StockUniverseSchema, type PoolRef, type SnapshotRef,
} from "@/contracts/dto";
import { requestFingerprint } from "@/server/platform/idempotency";
import { fail } from "@/server/platform/errors";

export const NORMALIZER_VERSION = "data-v1";

const finance = z.strictObject({
  inputs: z.tuple([RawInputSchema, RawInputSchema]), timing: FinancialTimingSchema,
  corroboration: SourceRefSchema.optional(),
});
// Snapshots seal the original units and states, including structurally valid legacy inputs.
// The metric reader checks their meaning before using the evidence in a calculation.
const stockInputs = z.strictObject({
  code: CodeSchema,
  pe: RawInputSchema,
  peAsOf: DateTimeSchema.optional(),
  peDateSource: SourceRefSchema.optional(),
  revenue: finance,
  profit: finance,
  bars: z.array(z.strictObject({ close: RawInputSchema, volume: RawInputSchema, suspensionSource: SourceRefSchema.optional() })).max(60),
});

const manifest = FinancialSnapshotSchema.omit({
  ref: true, saving: true, readableUntil: true, reproducible: true, status: true, freshness: true, reason: true,
});
const body = z.strictObject({
  manifest,
  universe: StockUniverseSchema,
  calendar: DateOnlySchema.array().min(1).max(60),
  calendarSource: SourceRefSchema,
  stocks: stockInputs.array().min(1).max(10),
}).refine(({ manifest: meta, universe, calendar, stocks }) =>
  samePool(meta.universe, universe.ref) && meta.dataLabel === universe.dataLabel &&
  meta.financePeriodEnd <= meta.quoteDate && Date.parse(meta.disclosureCutoff) <= Date.parse(meta.capturedAt) &&
  calendar.at(-1) === meta.quoteDate && calendar.every((day, i) => i === 0 || day > calendar[i - 1]) &&
  universe.members.length === stocks.length && stocks.every((stock, i) =>
    stock.code === universe.members[i].code && (i === 0 || stock.code > stocks[i - 1].code) &&
    stock.bars.length === calendar.length && stock.bars.every(({ close, volume }, j) =>
      close.date === calendar[j] && volume.date === calendar[j]) &&
    [stock.revenue, stock.profit].every(({ timing }) => timing.periodEnd === meta.financePeriodEnd)),
);

export type SnapshotBody = z.infer<typeof body>;
export type StockInputs = z.infer<typeof stockInputs>;

const document = z.strictObject({
  ref: FinancialSnapshotSchema.shape.ref,
  body,
});
type SnapshotDocument = z.infer<typeof document>;
type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
export type Snapshot = Immutable<SnapshotDocument>;

function freeze<T>(value: T): Immutable<T> {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value as Immutable<T>;
}

function reference(content: SnapshotBody): SnapshotRef {
  const hash = requestFingerprint(JSON.parse(JSON.stringify(content)));
  return { id: `snapshot-v1-${hash}`, hash };
}

export function createSnapshot(input: SnapshotBody): Snapshot {
  const content = body.parse(input);
  return freeze({ ref: reference(content), body: content });
}

export function verifySnapshot(input: unknown, expected?: SnapshotRef): Snapshot {
  const parsed = document.safeParse(input);
  if (parsed.success) {
    const { ref, body: content } = parsed.data;
    if (sameSnapshot(ref, reference(content)) && (!expected || sameSnapshot(ref, expected))) return freeze(parsed.data);
  }
  throw fail("SNAPSHOT_UNAVAILABLE", "快照内容与版本无法核对", true);
}

export function samePool(a: PoolRef, b: PoolRef) {
  return a.id === b.id && a.version === b.version;
}

export function sameSnapshot(a: SnapshotRef, b: SnapshotRef) {
  return a.id === b.id && a.hash === b.hash;
}

export function supportsSnapshot(snapshot: Snapshot) {
  const meta = snapshot.body.manifest;
  return meta.metricVersion === METRIC_VERSION && meta.normalizerVersion === NORMALIZER_VERSION;
}
