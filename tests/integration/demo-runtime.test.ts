import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { METRIC_VERSION } from "@/contracts/catalog";
import { createDemoSnapshot, demoUniverse } from "@/server/data/demo-snapshot";
import { publicationRunArtifactPrefix } from "@/server/screening/publication-run-store";
import { loadServerConfig } from "@/server/platform/config";
import { sweepDemoState } from "@/server/platform/demo-cleanup";
import { demoDataAccess } from "@/server/platform/demo-runtime";
import { requestFingerprint } from "@/server/platform/idempotency";
import { createSession, encodeSessionCookie, readSession, subjectOf } from "@/server/platform/session";
import { MemoryPrivateStore } from "@/server/platform/store";
import { publicationWorkspacePrefix } from "@/server/platform/workspace-publication";

const cutoff = "2026-12-13T12:00:00Z";
const end = Date.parse(cutoff);
const demoEnvironment = {
  NETLIFY: "true", CONTEXT: "production", DEPLOY_ID: "demo-unit-test", FINLENS_MODE: "demo",
  FINLENS_ORIGIN: "https://demo.invalid", FINLENS_SESSION_SECRET: "unit-test-only-session-signing-value-v1",
  FINLENS_DEMO_ACCESS_CODE: "unit-test-only-demo-access-value-v1", FINLENS_DEMO_EXPIRES_AT: cutoff,
  FINLENS_UI_FIXTURE: "1", FINLENS_REVIEW_ENABLED: "1", FINLENS_REVIEW_STORE: "unrelated-review",
  HITHINK_FINANCE_API_KEY: "unit-test-finance-canary",
};

test("demo has its own secure session, exact cutoff and synthetic-only grants", async () => {
  const config = loadServerConfig(demoEnvironment);
  const review = loadServerConfig({ ...demoEnvironment, FINLENS_MODE: "review", FINLENS_REVIEW_ENABLED: "0" });
  expect(review.reviewStore).toBeUndefined();
  expect(config.fuyaoApiKey).toBeUndefined();
  expect(config.reviewStore).toBeUndefined();
  expect(loadServerConfig({ ...demoEnvironment, CONTEXT: "deploy-preview" }).demo).toBeUndefined();
  expect(loadServerConfig({ ...demoEnvironment, FINLENS_DEMO_ACCESS_CODE: "" }).demo).toBeUndefined();
  const session = createSession(config, { id: "demo-test", scope: "demo" }, end - 5_000);
  const cookie = encodeSessionCookie(session, config, end - 5_000);
  expect(cookie).toMatch(/^__Host-finlens_demo=.*Path=\/; HttpOnly; SameSite=Lax; Max-Age=5; Secure$/);
  const request = new Request(config.origin, { headers: { Cookie: cookie.split(";")[0] } });
  expect(readSession(request, config, end - 1)).toEqual(session);
  expect(readSession(request, config, end)).toBeUndefined();
  expect(readSession(request, review, end - 1)).toBeUndefined();
  const nextDeploy = loadServerConfig({ ...demoEnvironment, DEPLOY_ID: "different-deploy" });
  expect(readSession(request, nextDeploy, end - 1)).toBeUndefined();
  let now = end - 1;
  const sample = createDemoSnapshot();
  const access = demoDataAccess(config, sample, () => now);
  const subject = subjectOf(session);
  expect(await access.can(subject, { kind: "screen", universe: demoUniverse.ref, snapshot: sample.ref })).toBe(true);
  expect(await access.can(subject, { kind: "screen", universe: { ...demoUniverse.ref, id: "auto-development" } })).toBe(false);
  expect(await access.can(subject, { kind: "evidence", runId: "r", snapshot: { ...sample.ref, hash: "0".repeat(64) } })).toBe(false);
  now = end;
  expect(await access.can(subject, { kind: "model" })).toBe(false);
});

test("demo sweep applies exact-version tombstones to expired state and ignores legacy layout", async () => {
  const history = new Map<string, unknown>();
  const memory = new MemoryPrivateStore();
  const store = {
    read: memory.read.bind(memory),
    async write(...args: Parameters<typeof memory.write>) {
      const result = await memory.write(...args);
      if (result.written) history.set(args[0], args[1]);
      return result;
    },
    async *keys(prefix: string) { for (const key of history.keys()) if (key.startsWith(prefix)) yield key; },
  };
  const scope = { sessionId: randomUUID(), subjectId: "demo-fixture", workspaceId: randomUUID() };
  const workKey = publicationWorkspacePrefix + requestFingerprint([scope.subjectId, scope.sessionId, scope.workspaceId]);
  const runId = randomUUID();
  const runKey = publicationRunArtifactPrefix + runId;
  const oldKey = "runs-v1/" + runId;
  const snapshot = createDemoSnapshot();
  const state = { expiresAt: end, strategy: { version: randomUUID(), value: { originalText: "合成测试原句" } } };
  const rule = { id: "demo-fixture-rule", revision: 1, universe: demoUniverse.ref, metricVersion: METRIC_VERSION,
    logical: "and", conditions: [{ id: "pe", metricId: "pe_ttm", op: "lte", threshold: "20", unit: "multiple" }] };
  const entries = [
    [workKey, state], [oldKey, state],
    [runKey, { runId, scope, workspaceExpiresAt: end, executedAt: new Date(end - 1_000).toISOString(),
      snapshot: snapshot.ref, rule, ruleHash: "1".repeat(64), digest: "2".repeat(64), engineVersion: "engine-v1",
      retainUntil: end, leaseUntil: end }],
    ["demo-rate-v1/api/expired", { expiresAt: end, count: 10 }],
    ["t05-model-rate-v1/global", { minute: end / 60_000 - 1, count: 10 }],
  ] as const;
  for (const [key, value] of entries) await store.write(key, value, { onlyIfNew: true });
  const oldWork = await store.read(workKey);
  const oldRun = await store.read(runKey);
  expect(await sweepDemoState(store, undefined, () => end - 1)).toMatchObject({ workspaces: 0, artifacts: 0, counters: 0 });
  expect(await sweepDemoState(store, undefined, () => end)).toEqual({ workspaces: 1, artifacts: 1, counters: 2, retry: 0, invalid: 0 });
  expect(await store.read(workKey)).toMatchObject({ value: { closed: true, expiresAt: end } });
  expect((await store.read(workKey))?.value).not.toHaveProperty("strategy.value");
  expect(await store.read(runKey)).toMatchObject({ value: { state: "erased" } });
  expect(await store.read(oldKey)).toMatchObject({ value: state });
  expect((await store.write(workKey, state, { onlyIfMatch: oldWork!.version })).written).toBe(false);
  expect((await store.write(runKey, {}, { onlyIfMatch: oldRun!.version })).written).toBe(false);
  expect(await sweepDemoState(store, undefined, () => end)).toEqual({ workspaces: 0, artifacts: 0, counters: 0, retry: 0, invalid: 0 });
});
