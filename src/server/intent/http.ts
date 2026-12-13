import "server-only";
import { IntentRequestSchema, StrategyRequestSchema } from "@/contracts/api";
import { requireAccess } from "@/server/platform/access";
import { loadServerConfig, type ServerConfig } from "@/server/platform/config";
import { ApiFailure, fail } from "@/server/platform/errors";
import { jsonError, jsonOk, readIdempotencyKey, readJson, requestIdOf, requireContractVersion } from "@/server/platform/http";
import { logEvent } from "@/server/platform/log";
import { requireSession } from "@/server/platform/session";
import { budgets, withDeadline } from "@/server/platform/timeout";
import { processStrategy } from "@/server/strategy/confirmation";
import { localStrategyPorts, openStrategySession, type StrategyPorts } from "@/server/strategy/runtime";
import { takeModelQuota } from "@/server/strategy/workspace";
import { createDeepSeekAdapter, PROMPT_VERSION, type LLMAdapter } from "./deepseek";
import { submitIntent } from "./submission";

type Dependencies = {
  config?: () => ServerConfig;
  ports?: (config: ServerConfig) => StrategyPorts;
  adapter?: (config: ServerConfig, requestId: string) => LLMAdapter;
};

export function createIntentHandler(deps: Dependencies = {}) {
  return async (request: Request): Promise<Response> => {
    const requestId = requestIdOf(request);
    const started = performance.now();
    const deadline = Date.now() + budgets.intent;
    try {
      const response = await withDeadline(async (signal) => {
        requireContractVersion(request);
        const config = (deps.config ?? loadServerConfig)();
        const session = requireSession(request, config, true);
        const input = await readJson(request, IntentRequestSchema, signal);
        const key = readIdempotencyKey(request);
        const ports = (deps.ports ?? localStrategyPorts)(config);
        const opened = await openStrategySession(session, input.workspaceId, config, ports, signal);
        await requireAccess(ports.access, opened.subject, { kind: "model" }, signal);
        const adapter = deps.adapter?.(config, requestId) ?? createDeepSeekAdapter(config, {
          requestId, telemetry: (event) => console.info(JSON.stringify({ event: "finlens.llm", ...event })),
        });
        if (adapter.origin === "fixture" && config.mode !== "local") throw fail("ACCESS_DENIED", "评审环境禁用解析夹具");
        const data = await submitIntent(input, {
          catalog: opened.catalog, pools: opened.pools, adapter, signal,
          protectedSecrets: [config.deepSeekApiKey, config.fuyaoApiKey, config.sessionKey, config.demo?.accessCode],
          beforeGenerate: () => takeModelQuota(ports.store, opened.subject.id, signal),
        }, opened.workspace, key, deadline);
        return jsonOk(requestId, data);
      }, budgets.intent, request.signal);
      logEvent({ requestId, operation: "intent", elapsedMs: performance.now() - started, outcome: "ok", version: PROMPT_VERSION });
      return response;
    } catch (error) {
      const caught = error instanceof ApiFailure && error.detail.code === "TIMEOUT"
        ? fail("LLM_TIMEOUT", "AI 解析请求超时，请重试或手动编辑条件", true) : error;
      logEvent({ requestId, operation: "intent", elapsedMs: performance.now() - started, outcome: "error",
        errorCode: caught instanceof ApiFailure ? caught.detail.code : "INTERNAL", version: PROMPT_VERSION });
      return jsonError(requestId, caught);
    }
  };
}

export function createStrategyHandler(deps: Dependencies = {}) {
  return async (request: Request): Promise<Response> => {
    const requestId = requestIdOf(request);
    try {
      return await withDeadline(async (signal) => {
        requireContractVersion(request);
        const config = (deps.config ?? loadServerConfig)();
        const session = requireSession(request, config, true);
        const input = await readJson(request, StrategyRequestSchema, signal);
        const key = input.action === "confirm" ? readIdempotencyKey(request) : undefined;
        const ports = (deps.ports ?? localStrategyPorts)(config);
        const opened = await openStrategySession(session, input.workspaceId, config, ports, signal);
        return jsonOk(requestId, await processStrategy(input, opened, key));
      }, budgets.validate, request.signal);
    } catch (error) {
      return jsonError(requestId, error);
    }
  };
}
