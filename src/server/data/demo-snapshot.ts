import "server-only";
import { demoDataNotice } from "@/contracts/demo-label";
import { StockUniverseSchema } from "@/contracts/dto";
import { syntheticBody } from "./fixture";
import { createSnapshot } from "./snapshot";

export const demoUniverse = StockUniverseSchema.parse({
  ref: { id: "auto-synthetic-demo", version: "demo-v1" },
  label: "虚构汽车行业样本 · " + demoDataNotice,
  purpose: "development",
  selectionDate: "2026-12-11",
  dataLabel: "fixture",
  source: { provider: "fixture", locator: "FinLens 自建样本（虚构公司、标识与数值）。" + demoDataNotice },
  members: ["云弦汽车", "澜轨客车", "栖曜车业", "砺舟汽车", "青砾动力"].map((name, i) => ({
    code: `99990${i + 1}.SH`, name: `${name}（虚构）`,
  })),
});

export function createDemoSnapshot() {
  return createSnapshot(syntheticBody(demoUniverse, (stock, day) => {
    const swings = [0, 7, 2, 10, 5];
    return String(80 + (day + swings[day % swings.length] * (stock + 1)) / 100);
  }));
}
