import "server-only";
import { METRIC_VERSION, metricCatalog } from "@/contracts/catalog";
import { fixedUniverses } from "@/contracts/universes.server";
import { createDemoSnapshot, demoUniverse } from "@/server/data/demo-snapshot";
import { createFixtureSnapshot, fixtureUniverses } from "@/server/data/fixture";
import { SnapshotRepository, type DataAccess } from "@/server/data/repository";
import { samePool, sameSnapshot } from "@/server/data/snapshot";
import { createIntentHandler, createStrategyHandler } from "@/server/intent/http";
import { createDataRoutes } from "@/server/screening/data-routes";
import type { StrategyPorts } from "@/server/strategy/runtime";
import { requireAccess } from "./access";
import { localFixtureEnabled, loadServerConfig, type ServerConfig } from "./config";
import { demoDataAccess, demoPublisher, openDemoStore, requireDemo, takeDemoRequest } from "./demo-runtime";
import { fail } from "./errors";
import { jsonError, requestIdOf, requireContractVersion } from "./http";
import { openLocalPublicationStore } from "./local-publication-store";
import { bindPublicationRuntime } from "./publication-runtime";
import { openReviewRuntime } from "./review-runtime";
import { requireOrigin, requireSession, subjectOf } from "./session";
import { MemoryPrivateStore, type PrivateStore } from "./store";
import { budgets, withDeadline } from "./timeout";

const halfHour = 30 * 60 * 1000;
const fixturePublisher = { id: "local-fixture-publisher", scope: "local" } as const;
const fixtureLicense = "local-synthetic-v1";

function compose(config: ServerConfig) {
  const local = config.mode === "local";
  const demo = config.mode === "demo" && config.demo;
  const review = openReviewRuntime(config);
  const fixture = local && localFixtureEnabled();
  const universes = config.mode === "demo" ? (demo ? [demoUniverse] : [])
    : (fixture ? fixtureUniverses : fixedUniverses).filter(({ purpose }) => purpose === "development");
  const privateStore = demo ? openDemoStore(config) : local ? openLocalPublicationStore(config) : review?.store;
  const snapshot = demo ? createDemoSnapshot() : fixture ? createFixtureSnapshot() : undefined;
  const immutableStore = snapshot && new MemoryPrivateStore();
  const expires = Date.now() + 24 * 60 * 60 * 1000;
  let published: Promise<unknown> | undefined;

  const access: DataAccess = (demo && snapshot ? demoDataAccess(config, snapshot) : review?.access) ?? {
    async can(subject, action, signal) {
      signal?.throwIfAborted();
      if (!local || subject.scope !== "local") return false;
      switch (action.kind) {
        case "bootstrap":
        case "catalog":
        case "model":
          return true;
        case "publish_snapshot":
          return !!snapshot && subject === fixturePublisher && samePool(action.universe, snapshot.body.manifest.universe);
        case "read_snapshot":
        case "screen":
        case "diff":
          return universes.some(({ ref }) => samePool(ref, action.universe));
        case "evidence":
        case "save_summary":
        case "save_references":
          return !!snapshot && sameSnapshot(action.snapshot, snapshot.ref);
      }
    },
    async retentionGrant(subject, { ref, manifest }) {
      return snapshot && subject === fixturePublisher && manifest.dataLabel === "fixture" && sameSnapshot(ref, snapshot.ref)
        ? { licenseId: fixtureLicense, retainUntil: expires } : null;
    },
    async readGrant(subject, { ref, manifest, licenseId }) {
      if (!snapshot || subject.scope !== "local" || manifest.dataLabel !== "fixture" ||
          licenseId !== fixtureLicense || !sameSnapshot(ref, snapshot.ref)) return null;
      return {
        readableUntil: expires, freshness: { kind: "historical" }, historicalReplay: true,
        evidence: "values", evidenceInputs: true, runRetentionUntil: Date.now() + halfHour, saving: "summary_and_refs",
      };
    },
  };

  const dataStore: PrivateStore | undefined = privateStore && {
    async read(key, signal) {
      if (!immutableStore || !snapshot || !key.startsWith("snapshots-v1/")) return privateStore.read(key, signal);
      // The synthetic corpus is deterministic and can be rebuilt in every route worker.
      published ??= new SnapshotRepository(immutableStore, access).publish(demo ? demoPublisher : fixturePublisher, snapshot)
        .catch((error: unknown) => { published = undefined; throw error; });
      await published;
      return immutableStore.read(key, signal);
    },
    write(key, value, condition, signal) {
      return privateStore.write(key, value, condition, signal);
    },
  };
  const joint = privateStore && bindPublicationRuntime(config, {
    store: privateStore, access, metricVersion: METRIC_VERSION, metrics: metricCatalog,
    async pools(subject, signal) {
      const allowed = await Promise.all(universes.map(({ ref }) => access.can(subject, { kind: "read_snapshot", universe: ref }, signal)));
      return universes.filter((_, i) => allowed[i]).map(({ ref, label }) => ({ ref, label }));
    },
  });
  const ports = (): StrategyPorts => {
    if (!joint) throw fail("ACCESS_DENIED", "评审准入与私有存储尚未配置");
    return joint.strategyPorts;
  };
  const currentConfig = () => config;
  return {
    intent: createIntentHandler({ config: currentConfig, ports }),
    strategy: createStrategyHandler({ config: currentConfig, ports }),
    expires,
    async requireAdmission(request: Request, model: boolean) {
      if (local) return;
      requireContractVersion(request);
      if (config.mode === "demo") {
        requireDemo(config);
        const session = requireSession(request, config, request.method === "POST");
        await withDeadline((signal) => takeDemoRequest(config, session, model, signal), budgets.read, request.signal);
        return session.expires * 1000;
      }
      if (request.method === "POST") requireOrigin(request, config);
      const session = requireSession(request, config);
      if (!review) throw fail("ACCESS_DENIED", "评审入口尚未配置");
      await withDeadline((signal) => requireAccess(review.access, subjectOf(session), { kind: "bootstrap" }, signal),
        budgets.read, request.signal);
    },
    data: createDataRoutes({
      config: currentConfig, access, store: dataStore, universes, publication: joint?.publication,
    }),
  };
}

let runtime: ReturnType<typeof compose> | undefined;
export async function dispatchPlatform(request: Request, handle: (runtime: ReturnType<typeof compose>) => Promise<Response>, model = false) {
  try {
    if (!runtime || runtime.expires - halfHour <= Date.now()) runtime = compose(loadServerConfig());
    const demoExpires = await runtime.requireAdmission(request, model);
    const response = await handle(runtime);
    if (demoExpires && Date.now() >= demoExpires) throw fail("SESSION_REQUIRED", "演示会话已结束，请重新准入");
    return response;
  } catch (error) {
    return jsonError(requestIdOf(request), error);
  }
}
