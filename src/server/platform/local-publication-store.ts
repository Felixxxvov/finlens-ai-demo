import "server-only";
import { resolve } from "node:path";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { sweepPublicationRuns } from "@/server/screening/publication-run-store";
import { LocalStrategyStore } from "@/server/strategy/local-store";
import { loadServerConfig, localFixtureEnabled, type ServerConfig } from "./config";
import { workspacePublicationFactory } from "./publication-runtime";

type LocalStores = Map<string, LocalStrategyStore>;
const processState = globalThis as typeof globalThis & {
  finlensPublicationStores?: LocalStores;
  finlensCleanupLifecycle?: WeakSet<LocalStrategyStore>;
};

export function openLocalPublicationStore(config: ServerConfig) {
  const port = new URL(config.origin).port || "default";
  const path = resolve(".local", `t09-${config.mode === "demo" ? "demo" : localFixtureEnabled() ? "fixture" : "local"}-${port}.sqlite`);
  const stores = processState.finlensPublicationStores ??= new Map();
  const existing = stores.get(path);
  if (existing) return existing;
  const store = new LocalStrategyStore(config.sessionKey, path, Date.now, async (store, signal) => {
    const { retry, invalidKeys } = await sweepPublicationRuns(store, workspacePublicationFactory(store), signal);
    if (retry || invalidKeys.length) {
      console.warn(JSON.stringify({ event: "finlens.local_run_cleanup", retry, invalid: invalidKeys.length }));
    }
  });
  stores.set(path, store);
  return store;
}

export async function startLocalPublicationCleanup() {
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) return;
  const config = loadServerConfig();
  if (config.mode !== "local") return;
  const store = openLocalPublicationStore(config);
  const lifecycle = processState.finlensCleanupLifecycle ??= new WeakSet();
  const stop = () => {
    lifecycle.delete(store);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    process.removeListener("exit", stop);
    void store.stopCleanup().catch(() => {
      console.warn(JSON.stringify({ event: "finlens.local_sqlite_cleanup", outcome: "shutdown_error" }));
    });
  };
  if (!lifecycle.has(store)) {
    lifecycle.add(store);
    process.prependOnceListener("SIGINT", stop);
    process.prependOnceListener("SIGTERM", stop);
    process.once("exit", stop);
  }
  await store.startCleanup().catch(() => {
    // The periodic scan will retry. Inaccessible records are retained fail-closed.
    console.warn(JSON.stringify({ event: "finlens.local_sqlite_cleanup", outcome: "startup_error" }));
  });
}
