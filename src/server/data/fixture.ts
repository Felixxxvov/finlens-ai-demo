import "server-only";
import { METRIC_VERSION } from "@/contracts/catalog";
import type { RawInput, SourceRef, StockUniverse } from "@/contracts/dto";
import { fixedUniverses } from "@/contracts/universes.server";
import { createSnapshot, NORMALIZER_VERSION, type SnapshotBody } from "./snapshot";

const source = { provider: "fixture", locator: "FinLens 本地合成样本，所有金融字段及交易状态均为构造值" } satisfies SourceRef;

export const fixtureUniverses = fixedUniverses.map((universe) => ({
  ...universe, source, dataLabel: "fixture" as const,
  label: `合成开发样本（${universe.members.length} 只）`,
}));

export function fixtureBody(size: 5 | 10 = 5): SnapshotBody {
  const universe = fixtureUniverses.find((item) => item.members.length === size)!;
  return syntheticBody(universe);
}

export function syntheticBody(universe: StockUniverse, closeFor: (stock: number, day: number) => string = () => "100"): SnapshotBody {
  const { source } = universe;
  function input(key: string, field: string, unit: RawInput["unit"], rawValue: string | null, date?: string): RawInput {
    return rawValue === null ? { key, field, source, unit, date, rawValue, state: "missing", reason: "MISSING_FIELD" }
      : { key, field, source, unit, date, rawValue, rawText: rawValue, state: "available" };
  }
  const quoteDate = "2026-12-11";
  const calendar: string[] = [];
  const oneDay = 86_400_000;
  for (let day = Date.parse(quoteDate); calendar.length < 60; day -= oneDay) {
    const date = new Date(day);
    if (date.getUTCDay() % 6 !== 0) calendar.unshift(date.toISOString().slice(0, 10));
  }
  const timing = {
    periodEnd: "2026-09-30", comparisonPeriodEnd: "2025-09-30", disclosedDate: "2026-10-30", filingRevision: "fixture-q3-v1",
  };
  const finance = (field: string, current: string, prior: string) => ({ timing, inputs: [
    input("current", `${field}.current_ytd`, "CNY", current, timing.periodEnd),
    input("comparison", `${field}.prior_ytd`, "CNY", prior, timing.comparisonPeriodEnd),
  ] as [RawInput, RawInput] });
  return {
    universe,
    manifest: {
      universe: universe.ref, dataLabel: "fixture", quoteDate, financePeriodEnd: timing.periodEnd,
      disclosureCutoff: "2026-12-11T08:00:00.000Z", capturedAt: "2026-12-11T08:01:00.000Z", adjustment: "forward",
      adjustmentVersion: "fixture-forward-v1", calendarVersion: "fixture-weekdays-v1", metricVersion: METRIC_VERSION,
      normalizerVersion: NORMALIZER_VERSION, sources: [source],
    },
    calendar, calendarSource: source,
    stocks: universe.members.map(({ code }, i) => {
      const valuation = input("pe", "pe_ttm", "multiple", ["17", "24", "-5", null, "20.004"][i % 5], i % 5 === 4 ? undefined : quoteDate);
      return {
        code, pe: i % 5 === 4 ? { ...valuation, state: "unverified_time", reason: "TIME_UNVERIFIED" } : valuation,
        revenue: finance("operating_income", "105", "100"),
        profit: finance("parent_holder_net_profit", ["12", "-2", "2", "2", "12"][i % 5], ["10", "10", "-10", "0", "10"][i % 5]),
        bars: calendar.map((date, j) => ({
          close: input(`close-${date}`, "close_price", "CNY_per_share", closeFor(i, j), date),
          volume: input(`volume-${date}`, "volume", "shares", "1000", date),
        })),
      };
    }),
  };
}

export function createFixtureSnapshot(size: 5 | 10 = 5) {
  return createSnapshot(fixtureBody(size));
}
