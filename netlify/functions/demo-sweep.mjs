import { createHmac } from "node:crypto";
import { netlifyDeployment } from "../deployment.mjs";

export const config = { schedule: "* * * * *" };

export default async function demoSweep() {
  const { FINLENS_MODE, FINLENS_ORIGIN, FINLENS_DEMO_SWEEP_SECRET } = process.env;
  if (FINLENS_MODE !== "demo" || !netlifyDeployment.production) return;
  if (!FINLENS_ORIGIN || !FINLENS_DEMO_SWEEP_SECRET || !netlifyDeployment.id) throw new Error("Demo cleanup configuration is missing");
  const origin = new URL(FINLENS_ORIGIN);
  if (origin.protocol !== "https:" || origin.origin !== FINLENS_ORIGIN) throw new Error("Invalid demo cleanup origin");
  const now = Date.now();
  const shard = (Math.floor(now / 60_000) % 16).toString(16);
  const signature = createHmac("sha256", FINLENS_DEMO_SWEEP_SECRET)
    .update(`finlens-demo-sweep-v1:${netlifyDeployment.id}:${now}:${shard}`).digest("hex");
  const response = await fetch(new URL("/api/internal/demo-sweep", origin), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(26_000),
    headers: {
      "X-FinLens-Sweep-Time": String(now), "X-FinLens-Sweep-Shard": shard, "X-FinLens-Sweep-Signature": signature,
    },
  });
  if (!response.ok) throw new Error(`Demo cleanup HTTP ${response.status}`);
  const { data } = await response.json();
  console.info(JSON.stringify({ event: "finlens.demo_cleanup", shard, ...data }));
}
