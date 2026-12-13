import "server-only";
import { resolve } from "node:path";
import type { RunRequest } from "@/contracts/api";
import { METRIC_VERSION, metricCatalog } from "@/contracts/catalog";
import type { MetricDefinition, PoolRef } from "@/contracts/dto";
import { fixedUniverses } from "@/contracts/universes.server";
import { requireAccess, type AccessPolicy } from "@/server/platform/access";
import type { ServerConfig } from "@/server/platform/config";
import { fail } from "@/server/platform/errors";
import { bindWorkspace, subjectOf, type Session, type WorkspaceScope } from "@/server/platform/session";
import type { PrivateStore } from "@/server/platform/store";
import { WorkspacePublication, type WorkspacePublicationPort } from "@/server/platform/workspace-publication";
import { lookupPool } from "@/server/intent/parser";
import { verifyConfirmation, type ConfirmationSession } from "./confirmation";
import { LocalStrategyStore } from "./local-store";
import { StrategyWorkspace } from "./workspace";

export type StrategyPorts = {
  store: PrivateStore;
  publication?: (scope: WorkspaceScope, expiresAt: number) => WorkspacePublicationPort;
  now?: () => number;
  access: AccessPolicy;
  metricVersion: string;
  metrics: readonly MetricDefinition[];
  // The policy's per-subject projected list. Pass no members or source records to T05.
  pools(subject: ReturnType<typeof subjectOf>, signal?: AbortSignal): Promise<readonly { ref: PoolRef; label: string }[]>;
};

export function localStrategyPorts(config: ServerConfig): StrategyPorts {
  if (config.mode !== "local") throw fail("ACCESS_DENIED", "评审准入、权限与私有工作台存储尚未配置");
  const store = new LocalStrategyStore(config.sessionKey, resolve(".local", "t05-workspaces-" +
    (new URL(config.origin).port || "default") + ".sqlite"));
  return {
    store,
    publication: (scope, expiresAt) => new WorkspacePublication(store, scope, expiresAt),
    access: {
      async can(subject, action) {
        return subject.scope === "local" && (action.kind === "catalog" || action.kind === "model");
      },
    },
    metricVersion: METRIC_VERSION,
    metrics: metricCatalog,
    async pools() {
      return fixedUniverses.filter((pool) => pool.purpose === "development")
        .map(({ ref, label }) => ({ ref, label }));
    },
  };
}

export async function openStrategySession(session: Session, workspaceId: string, config: ServerConfig,
                                          ports: StrategyPorts, signal?: AbortSignal) {
  const scope = bindWorkspace(session, workspaceId);
  const publication = ports.publication?.(scope, session.expires * 1000);
  // The local pre-cutover composition and differential tests still supply their own store.
  if (!publication && config.mode !== "local") {
    throw fail("ACCESS_DENIED", "评审策略发布端口尚未配置");
  }
  const context = await openWithStore(session, scope, config, ports, publication?.strategyStore() ?? ports.store, signal);
  return { ...context, requiresPinnedVerification: Boolean(publication) };
}

export function bindPublishedConfirmation(input: RunRequest, session: Session, config: ServerConfig,
  ports: StrategyPorts, publication: WorkspacePublicationPort) {
  const scope = bindWorkspace(session, input.workspaceId);
  // One verifier per original run request. A refresh accepts only a cancellation signal.
  const request = structuredClone(input);
  return (signal?: AbortSignal) => publication.verify(async (pinned) =>
    verifyConfirmation(request, await openWithStore(session, scope, config, ports, pinned, signal)), signal);
}

async function openWithStore(session: Session, scope: WorkspaceScope, config: ServerConfig,
                             ports: StrategyPorts, store: PrivateStore, signal?: AbortSignal) {
  const subject = subjectOf(session);
  await requireAccess(ports.access, subject, { kind: "catalog" }, signal);
  const pools = await ports.pools(subject, signal);
  const workspace = new StrategyWorkspace(store, scope, session.expires * 1000, ports.now);
  const context: ConfirmationSession = {
    workspace, signingKey: config.sessionKey,
    catalog: { metricVersion: ports.metricVersion, metrics: ports.metrics, universes: pools.map(({ ref }) => ref) },
    signal,
    async authorize(pool, abort) {
      await requireAccess(ports.access, subject, { kind: "catalog" }, abort);
      lookupPool(pool, await ports.pools(subject, abort));
    },
  };
  return { ...context, pools, subject };
}
