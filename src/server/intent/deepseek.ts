import "server-only";
import { z } from "zod";
import { RequestIdSchema } from "@/contracts/api";
import { ApiFailure, fail } from "@/server/platform/errors";
import { budgets, withDeadline } from "@/server/platform/timeout";

export const PROMPT_VERSION = "finlens-intent-v1.0";
export type Prompt = { system: string; user: string };
export type ModelTelemetry = {
  requestId: string;
  model: string;
  promptVersion: string;
  elapsedMs: number;
  attempts: number;
  httpStatus?: number;
  errorCode?: ApiFailure["detail"]["code"];
  promptTokens?: number;
  completionTokens?: number;
};
export interface LLMAdapter {
  readonly origin: "live_model" | "fixture";
  generateJson(input: Prompt, signal?: AbortSignal): Promise<unknown>;
}

const completion = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullable(),
    message: z.object({ content: z.string().nullable().optional() }),
  })).min(1),
  usage: z.object({ prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative() }).optional(),
});
const endpoint = "https://api.deepseek.com/chat/completions";
const attemptMs = 6000;

class RetryableModelFailure extends ApiFailure {}

function malformed(retry = false) {
  const detail = { code: "LLM_INVALID_OUTPUT", message: "AI 返回的提议无效，请重试或手动编辑条件", retryable: true } as const;
  return retry ? new RetryableModelFailure(detail) : new ApiFailure(detail);
}

function retryAfter(value: string | null) {
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 3600) : undefined;
}

function upstreamFailure(status: number, headers: Headers): ApiFailure {
  if (status === 401 || status === 403) return fail("LLM_AUTH", "AI 服务认证不可用，可手动编辑条件");
  if (status === 402) return fail("LLM_BALANCE", "AI 服务余额不足，可手动编辑条件");
  if (status === 429) return new ApiFailure({
    code: "LLM_RATE_LIMIT", message: "AI 服务调用繁忙，请稍后重试或手动编辑条件",
    retryable: true, retryAfterSeconds: retryAfter(headers.get("retry-after")),
  });
  if (status === 408 || status === 504) return new RetryableModelFailure({
    code: "LLM_TIMEOUT", message: "AI 解析超时，请重试或手动编辑条件", retryable: true,
  });
  const detail = {
    code: "LLM_UPSTREAM", message: "AI 服务暂时无法处理请求，可手动编辑条件", retryable: status >= 500,
  } as const;
  return status >= 500 ? new RetryableModelFailure(detail) : new ApiFailure(detail);
}

function timeout() {
  return new RetryableModelFailure({
    code: "LLM_TIMEOUT", message: "AI 解析超时，请重试或手动编辑条件", retryable: true,
  });
}

function backoff(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 180);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function createDeepSeekAdapter(
  config: { deepSeekApiKey?: string; deepSeekModel: string },
  options: { requestId: string; telemetry?: (event: ModelTelemetry) => void; transport?: typeof fetch },
): LLMAdapter {
  const transport = options.transport ?? fetch;
  const model = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/).parse(config.deepSeekModel);
  const requestId = RequestIdSchema.parse(options.requestId);
  return {
    origin: "live_model",
    async generateJson(input, signal) {
      const started = performance.now();
      const event: ModelTelemetry = { requestId, model, promptVersion: PROMPT_VERSION, elapsedMs: 0, attempts: 0 };
      try {
        if (!config.deepSeekApiKey) throw fail("LLM_AUTH", "AI 服务尚未配置，可手动编辑条件");
        return await withDeadline(async (budget) => {
          for (let attempt = 0; ; attempt++) {
            try {
              event.attempts++;
              delete event.httpStatus;
              return await withDeadline(async (attemptSignal) => {
                let response: Response;
                try {
                  response = await transport(endpoint, {
                    method: "POST", signal: attemptSignal, redirect: "error", cache: "no-store",
                    headers: { Authorization: `Bearer ${config.deepSeekApiKey}`, "Content-Type": "application/json" },
                    body: JSON.stringify({
                      model, messages: [{ role: "system", content: input.system }, { role: "user", content: input.user }],
                      response_format: { type: "json_object" }, stream: false,
                      ...(model === "deepseek-flash" || model === "deepseek-pro" ? { thinking: { type: "disabled" } } : {}),
                      temperature: 0, max_tokens: 1600,
                    }),
                  });
                } catch (error) {
                  if (attemptSignal.aborted) throw error;
                  throw new RetryableModelFailure({
                    code: "LLM_UPSTREAM", message: "AI 服务连接失败，请重试或手动编辑条件", retryable: true,
                  });
                }
                event.httpStatus = response.status;
                if (!response.ok) {
                  void response.body?.cancel().catch(() => undefined);
                  throw upstreamFailure(response.status, response.headers);
                }
                const envelope = completion.safeParse(await response.json().catch((error: unknown) => {
                  if (attemptSignal.aborted) throw error;
                  throw error instanceof SyntaxError ? malformed(true) : upstreamFailure(503, new Headers());
                }));
                if (!envelope.success) throw malformed();
                const choice = envelope.data.choices[0];
                const usage = envelope.data.usage;
                if (usage) {
                  event.promptTokens = (event.promptTokens ?? 0) + usage.prompt_tokens;
                  event.completionTokens = (event.completionTokens ?? 0) + usage.completion_tokens;
                }
                if (choice.finish_reason === "length" || !choice.message.content?.trim()) throw malformed(true);
                if (choice.finish_reason !== "stop") throw malformed();
                try {
                  return JSON.parse(choice.message.content) as unknown;
                } catch {
                  throw malformed(true);
                }
              }, attempt === 0 ? attemptMs : budgets.intent, budget);
            } catch (error) {
              budget.throwIfAborted();
              const classified = error instanceof ApiFailure && error.detail.code === "TIMEOUT" ? timeout() : error;
              if (attempt > 0 || !(classified instanceof RetryableModelFailure)) throw classified;
              await backoff(budget);
            }
          }
        }, budgets.intent, signal);
      } catch (error) {
        const classified = error instanceof ApiFailure && error.detail.code !== "TIMEOUT" ? error : timeout();
        event.errorCode = classified.detail.code;
        throw classified;
      } finally {
        event.elapsedMs = Math.round(performance.now() - started);
        options.telemetry?.(event);
      }
    },
  };
}
