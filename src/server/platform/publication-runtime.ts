import "server-only";
import type { RunPublication } from "@/server/screening/publication-runs";
import { bindPublishedConfirmation, type StrategyPorts } from "@/server/strategy/runtime";
import type { ServerConfig } from "./config";
import type { WorkspaceScope } from "./session";
import type { PrivateStore } from "./store";
import { WorkspacePublication } from "./workspace-publication";

export function workspacePublicationFactory(store: PrivateStore, now = Date.now) {
  return (scope: WorkspaceScope, originalExpiresAt: number) =>
    new WorkspacePublication(store, scope, originalExpiresAt, now);
}

export function bindPublicationRuntime(config: ServerConfig, ports: StrategyPorts) {
  const open = workspacePublicationFactory(ports.store, ports.now);
  const strategyPorts = { ...ports, publication: open };
  const publication: RunPublication = {
    open,
    artifacts: ports.store,
    verifyConfirmation: (input, session, port) => bindPublishedConfirmation(input, session, config, strategyPorts, port),
  };
  return { strategyPorts, publication };
}
