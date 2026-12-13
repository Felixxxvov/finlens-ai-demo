import "server-only";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { demoUniverse } from "@/server/data/demo-snapshot";
import type { DataAccess } from "@/server/data/repository";
import { samePool, sameSnapshot, type Snapshot } from "@/server/data/snapshot";
import type { AccessSubject } from "./access";
import { openReviewBlobs } from "./blobs-store";
import type { ServerConfig } from "./config";
import { ApiFailure, fail } from "./errors";
import { openLocalPublicationStore } from "./local-publication-store";
import type { Session } from "./session";
import type { PrivateStore } from "./store";

export const demoRatePrefix = "demo-rate-v1/";
export const demoPublisher = { id: "demo-synthetic-publisher", scope: "demo" } as const;
const licenseId = "demo-synthetic-v1";
const meter = z.strictObject({ count: z.int().nonnegative(), expiresAt: z.int().positive() });

export function requireDemo(config: ServerConfig, now = Date.now()) {
  if (!config.demo || now >= config.demo.expiresAt) throw fail("ACCESS_DENIED", "演示入口尚未开放或已结束");
  return config.demo;
}

export function openDemoStore(config: ServerConfig) {
  if (!config.demo) throw fail("ACCESS_DENIED", "演示入口尚未配置");
  return config.demo.loopback ? openLocalPublicationStore(config) : openReviewBlobs("finlens-t09-05-demo-v1");
}

async function reserve(store: PrivateStore, bucket: string, limit: number, expiresAt: number, signal: AbortSignal) {
  const key = demoRatePrefix + bucket;
  for (let attempt = 0; attempt < 5; attempt++) {
    const entry = await store.read(key, signal);
    if (Date.now() >= expiresAt) throw fail("ACCESS_DENIED", "演示期限已结束");
    const previous = meter.safeParse(entry?.value);
    const count = previous.success && previous.data.expiresAt > Date.now() ? previous.data.count : 0;
    if (count >= limit) throw new ApiFailure({
      code: "RATE_LIMIT", message: "演示请求已达到次数上限", retryable: bucket.startsWith("invalid/"),
      ...(bucket.startsWith("invalid/") ? { retryAfterSeconds: Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)) } : {}),
    });
    if ((await store.write(key, { count: count + 1, expiresAt },
      entry ? { onlyIfMatch: entry.version } : { onlyIfNew: true }, signal)).written) return;
  }
  throw fail("BUSY", "演示入口繁忙，请稍后重试", true);
}

export async function admitDemo(request: Request, config: ServerConfig, signal: AbortSignal): Promise<AccessSubject> {
  const demo = requireDemo(config);
  const candidate = request.headers.get("x-finlens-demo-code");
  if (!candidate) throw fail("ACCESS_DENIED", "请先输入评审访问码");
  const sha = (value: string) => createHash("sha256").update(value).digest();
  const store = openDemoStore(config);
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(candidate) || !timingSafeEqual(sha(candidate), sha(demo.accessCode))) {
    const endOfMinute = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
    await reserve(store, "invalid/global", 20, Math.min(endOfMinute, demo.expiresAt), signal);
    throw fail("ACCESS_DENIED", "评审访问码无效");
  }
  await reserve(store, "admissions", 48, demo.expiresAt, signal);
  return { id: "demo-" + randomUUID(), scope: "demo" };
}

export async function takeDemoRequest(config: ServerConfig, session: Session, model: boolean, signal: AbortSignal) {
  const demo = requireDemo(config);
  await reserve(openDemoStore(config), `${model ? "intent" : "api"}/${session.sessionId}`,
    model ? 24 : 160, Math.min(session.expires * 1000, demo.expiresAt), signal);
}

export function demoDataAccess(config: ServerConfig, snapshot: Snapshot, now = Date.now): DataAccess {
  const validSubject = (subject: AccessSubject) => subject.scope === "demo" &&
    (subject.expiresAt ?? 0) > now() && (config.demo?.expiresAt ?? 0) > now();
  const pool = (ref: Parameters<typeof samePool>[0]) => samePool(ref, demoUniverse.ref);
  const matches = (ref: Parameters<typeof sameSnapshot>[0]) => sameSnapshot(ref, snapshot.ref);
  return {
    async can(subject, action, signal) {
      signal?.throwIfAborted();
      if (action.kind === "publish_snapshot") return subject === demoPublisher && pool(action.universe);
      if (!validSubject(subject)) return false;
      switch (action.kind) {
        case "bootstrap": case "catalog": case "model": return true;
        case "read_snapshot": case "screen": case "diff":
          return pool(action.universe) && (!action.snapshot || matches(action.snapshot));
        case "evidence": case "save_summary": case "save_references": return matches(action.snapshot);
      }
    },
    async retentionGrant(subject, { manifest, ref }) {
      return subject === demoPublisher && config.demo && manifest.dataLabel === "fixture" && matches(ref)
        ? { licenseId, retainUntil: config.demo.expiresAt } : null;
    },
    async readGrant(subject, { manifest, licenseId: storedLicense, ref }) {
      if (!validSubject(subject) || !subject.expiresAt || manifest.dataLabel !== "fixture" ||
          storedLicense !== licenseId || !matches(ref)) return null;
      const until = Math.min(subject.expiresAt, config.demo!.expiresAt);
      return {
        readableUntil: until, runRetentionUntil: until, freshness: { kind: "historical" },
        historicalReplay: true, evidence: "values", evidenceInputs: true, saving: "summary_and_refs",
      };
    },
  };
}
