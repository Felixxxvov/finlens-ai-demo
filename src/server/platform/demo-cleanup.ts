import "server-only";
import { publicationRunArtifactPrefix, sweepPublicationRuns } from "@/server/screening/publication-run-store";
import { demoRatePrefix } from "./demo-runtime";
import { workspacePublicationFactory } from "./publication-runtime";
import type { PrivateStore } from "./store";
import { publicationWorkspacePrefix, sweepPublicationWorkspaces } from "./workspace-publication";

type CleanupStore = PrivateStore & { keys(prefix: string, signal?: AbortSignal): AsyncIterable<string> };
const erased = { state: "erased" } as const;

function isErased(value: unknown) {
  return !!value && typeof value === "object" && "state" in value && value.state === "erased";
}

async function visit(keys: AsyncIterable<string>, job: (keys: AsyncIterable<string>) => Promise<void>) {
  let batch: Promise<void>[] = [];
  let rejected = 0;
  try {
    for await (const key of keys) {
      async function* one() { yield key; }
      batch.push(job(one()).catch(() => { rejected++; }));
      if (batch.length === 12) {
        await Promise.all(batch);
        batch = [];
      }
    }
  } finally {
    await Promise.all(batch);
  }
  return rejected;
}

export async function sweepDemoState(store: CleanupStore, signal?: AbortSignal, now = Date.now, shard = "") {
  const summary = { workspaces: 0, artifacts: 0, counters: 0, retry: 0, invalid: 0 };
  const runStore = {
    write: store.write.bind(store),
    async read(key: string, readSignal?: AbortSignal) {
      const entry = await store.read(key, readSignal);
      return isErased(entry?.value) ? null : entry;
    },
    async eraseRunArtifact(key: string, version: string, writeSignal?: AbortSignal) {
      return (await store.write(key, erased, { onlyIfMatch: version }, writeSignal)).written;
    },
  };
  const workspace = workspacePublicationFactory(store, now);
  summary.retry += await visit(store.keys(publicationWorkspacePrefix + shard, signal), async (keys) => {
    const pruned = await sweepPublicationWorkspaces(store, keys, signal, now);
    summary.workspaces += pruned;
  });
  summary.retry += await visit(store.keys(publicationRunArtifactPrefix + shard, signal), async (keys) => {
    const result = await sweepPublicationRuns({ ...runStore, keys: () => keys }, workspace, signal, now);
    summary.artifacts += result.erased;
    summary.retry += result.retry;
    summary.invalid += result.invalidKeys.length;
  });
  const modelPrefix = "t05-model-rate-v1/";
  const counterPrefixes = [demoRatePrefix + "api/" + shard, demoRatePrefix + "intent/" + shard,
    demoRatePrefix + "admissions", demoRatePrefix + "invalid/", modelPrefix + "global", modelPrefix + shard];
  for (const prefix of new Set(counterPrefixes)) {
    summary.retry += await visit(store.keys(prefix, signal), async (keys) => {
      for await (const key of keys) {
        const entry = await store.read(key, signal);
        const value = entry?.value;
        if (!entry || !value || typeof value !== "object" || isErased(value)) continue;
        if ("minute" in value && value.minute === 0) continue;
        const expiresAt = "expiresAt" in value ? value.expiresAt
          : "minute" in value && typeof value.minute === "number" ? (value.minute + 1) * 60_000 : undefined;
        if (typeof expiresAt !== "number") { summary.invalid++; continue; }
        if (expiresAt <= now()) {
          const marker = key.startsWith(modelPrefix) ? { minute: 0, count: 0 } : erased;
          if ((await store.write(key, marker, { onlyIfMatch: entry.version }, signal)).written) {
            summary.counters++;
          } else summary.retry++;
        }
      }
    });
  }
  return summary;
}
