import { createHmac, timingSafeEqual } from "node:crypto";
import { loadServerConfig } from "@/server/platform/config";
import { sweepDemoState } from "@/server/platform/demo-cleanup";
import { openDemoStore } from "@/server/platform/demo-runtime";
import { fail } from "@/server/platform/errors";
import { jsonError, jsonOk, requestIdOf } from "@/server/platform/http";
import { withDeadline } from "@/server/platform/timeout";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const requestId = requestIdOf(request);
  try {
    const config = loadServerConfig();
    const secret = process.env.FINLENS_DEMO_SWEEP_SECRET;
    const deploy = config.demo?.deployId;
    const stamp = request.headers.get("x-finlens-sweep-time") ?? "";
    const shard = request.headers.get("x-finlens-sweep-shard") ?? "";
    const signature = request.headers.get("x-finlens-sweep-signature") ?? "";
    if (!config.demo || !deploy || !secret || secret.length < 32 || !/^\d{13}$/.test(stamp) ||
        !/^[a-f0-9]$/.test(shard) || !/^[a-f0-9]{64}$/.test(signature) || Math.abs(Date.now() - Number(stamp)) > 60_000) {
      throw fail("ACCESS_DENIED", "清理入口需要调度授权");
    }
    const expected = createHmac("sha256", secret).update(`finlens-demo-sweep-v1:${deploy}:${stamp}:${shard}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw fail("ACCESS_DENIED", "清理入口需要调度授权");
    const store = openDemoStore(config);
    const result = await withDeadline((signal) => sweepDemoState(store, signal, Date.now, shard), 23_000, request.signal);
    return jsonOk(requestId, result);
  } catch (error) {
    return jsonError(requestId, error);
  }
}
