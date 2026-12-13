import type { z } from "zod";
import {
  apiResponseSchema, businessRoutes, CONTRACT_HEADER, CONTRACT_VERSION, CSRF_HEADER, IDEMPOTENCY_HEADER,
  REQUEST_ID_HEADER, SessionDataSchema, type ConfirmationData, type IntentRequest, type RunRequest, type SessionData,
  type SnapshotQuery, type StrategyRequest,
} from "@/contracts/api";
import type { ApiError, Code, Id, ScreeningResult, StrategyDiff, UserIntent } from "@/contracts/dto";

export class FinLensError extends Error {
  constructor(
    message: string, readonly detail?: ApiError, readonly requestId?: string, readonly uncertain = false,
    readonly httpStatus?: number, readonly retryAt?: number,
  ) {
    super(message);
    this.name = "FinLensError";
  }
}

export function errorText(error: unknown): string {
  return error instanceof FinLensError ? error.message : "操作暂时无法完成，请重试。";
}

export function accessDenied(error: unknown): error is FinLensError {
  return error instanceof FinLensError && error.httpStatus === 403 && error.detail?.code === "ACCESS_DENIED";
}

export function referenceClosed(error: unknown): boolean {
  return accessDenied(error) || (error instanceof FinLensError &&
    ((error.httpStatus === 410 && error.detail?.code === "REFERENCE_EXPIRED") ||
     (error.httpStatus === 404 && error.detail?.code === "NOT_FOUND")));
}

export const unconfirmedOutcome = "先前操作的结果无法确认。";

type Envelope<T> = { status: "ok"; requestId: string; data: T } | { status: "error"; requestId: string; error: ApiError };

function retryDelay(response: Response, detail: ApiError) {
  const header = response.headers.get("Retry-After");
  const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - Date.now() : 0;
  return Math.max(Number.isFinite(delay) ? delay : 0, (detail.retryAfterSeconds ?? 0) * 1000, 1000);
}

async function send<T>(
  path: string,
  schema: z.ZodType<Envelope<T>>,
  options: { body?: string; csrf?: string; key?: string; signal?: AbortSignal; demoCode?: string } = {},
): Promise<T> {
  const requestId = crypto.randomUUID();
  const headers = new Headers({ [CONTRACT_HEADER]: CONTRACT_VERSION, [REQUEST_ID_HEADER]: requestId });
  if (options.body) headers.set("Content-Type", "application/json");
  if (options.csrf) headers.set(CSRF_HEADER, options.csrf);
  if (options.key) headers.set(IDEMPOTENCY_HEADER, options.key);
  if (options.demoCode) headers.set("X-FinLens-Demo-Code", options.demoCode);
  const timeout = AbortSignal.timeout(20_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try {
    signal.throwIfAborted();
    response = await fetch(path, {
      method: options.body ? "POST" : "GET", body: options.body,
      headers, signal, credentials: "same-origin", cache: "no-store", redirect: "error",
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new FinLensError(timeout.aborted ? "请求超时。" : "无法连接服务，请检查网络。", undefined, requestId, !!options.key);
  }
  if (response.headers.get(CONTRACT_HEADER) !== CONTRACT_VERSION) {
    throw new FinLensError("服务响应的契约版本无法验证。", undefined, requestId, !!options.key);
  }
  const envelope = schema.safeParse(await response.json().catch(() => null));
  options.signal?.throwIfAborted();
  if (!envelope.success || envelope.data.requestId !== requestId || response.headers.get(REQUEST_ID_HEADER) !== requestId ||
      (envelope.data.status === "ok" ? response.status !== 200 : response.status < 400)) {
    throw new FinLensError("服务响应无法验证，请重试。", undefined, requestId, !!options.key);
  }
  if (envelope.data.status === "error") {
    const detail = envelope.data.error;
    const busy = response.status === 409 && detail.code === "BUSY";
    const delay = busy ? retryDelay(response, detail) : undefined;
    const advice = delay ? " 请在 " + Math.ceil(delay / 1000) + " 秒后重试同一次操作。" : "";
    const unknown = response.status >= 500 && !detail.code.startsWith("LLM_");
    throw new FinLensError(detail.message + advice, detail, requestId, !!options.key && (busy || unknown),
      response.status, delay === undefined ? undefined : Date.now() + delay);
  }
  return envelope.data.data;
}

export function admitDemoSession(demoCode: string) {
  return send("/api/session", apiResponseSchema(SessionDataSchema), { body: "{}", demoCode });
}

function sessionRequired(error: unknown) {
  return error instanceof FinLensError && error.httpStatus === 401 && error.detail?.code === "SESSION_REQUIRED";
}

type WriteBody = IntentRequest | StrategyRequest | RunRequest;
type Write = {
  workspaceId: string; operation: WriteBody["action"]; body: string; key: string; session: SessionData;
  until: number; inFlight: boolean; uncertain: boolean; recovered: boolean; blocked: boolean; retryAt?: number;
};
type WriteCheck<T> = { until?: number; accept?: (data: T) => boolean; onSuperseded?: () => void };
type ScopeChange = { reason: "session" | "access"; uncertain: boolean };
const replayMs = 15 * 60_000;

function sameSession(before: SessionData, after: SessionData) {
  return Date.parse(before.expiresAt) > Date.now() && before.expiresAt === after.expiresAt &&
    before.csrfToken === after.csrfToken;
}

// The frozen DTO schemas give a stable field order. Serialize once and reuse those bytes.
export function workspaceApi() {
  let session: SessionData | undefined;
  let bootstrap: Promise<SessionData> | undefined;
  let epoch = 0;
  const writes = new Map<string, Write>();
  const listeners = new Set<(change: ScopeChange) => void>();

  function abandonWrites(predicate: (write: Write) => boolean = () => true) {
    let uncertain = false;
    for (const [slot, write] of writes) {
      if (!predicate(write)) continue;
      uncertain ||= write.inFlight || write.uncertain;
      write.blocked = true;
      writes.delete(slot);
    }
    return uncertain;
  }

  function invalidate(reason: ScopeChange["reason"]) {
    epoch++;
    if (reason === "session") session = undefined;
    const change = { reason, uncertain: abandonWrites() };
    for (const listener of listeners) listener(change);
  }

  function refresh() {
    bootstrap ??= send("/api/session", apiResponseSchema(SessionDataSchema), { body: "{}" }).then((data) => {
      if (Date.parse(data.expiresAt) <= Date.now()) throw new FinLensError("会话响应已到期。");
      if (session && !sameSession(session, data)) invalidate("session");
      session = data;
      return data;
    }).finally(() => { bootstrap = undefined; });
    return bootstrap;
  }

  async function ready() {
    if (session && Date.parse(session.expiresAt) > Date.now()) return session;
    if (session) invalidate("session");
    try {
      return await refresh();
    } catch (error) {
      if (accessDenied(error)) invalidate("access");
      throw error;
    }
  }

  async function recoverWrite(original: SessionData, signal: AbortSignal) {
    const started = epoch;
    let restored: SessionData;
    try {
      restored = await refresh();
    } catch (failure) {
      if (started === epoch) invalidate(accessDenied(failure) ? "access" : "session");
      throw failure;
    }
    signal.throwIfAborted();
    if (!sameSession(original, restored)) throw new FinLensError("会话已变化，请重新确认策略。");
  }

  async function request<T>(
    path: string, schema: z.ZodType<Envelope<T>>, signal: AbortSignal,
    { body, write, check, reference = false }: { body?: string; write?: Write; check?: WriteCheck<T>; reference?: boolean } = {},
  ) {
    const before = epoch;
    const current = write?.session ?? await ready();
    const started = epoch;
    if (body && before !== started) throw new FinLensError("会话已变化，请重新提交。");
    function assertCurrent() {
      signal.throwIfAborted();
      if (started !== epoch || !session || !sameSession(current, session) ||
          (write && (write.blocked || Date.now() >= write.until))) {
        throw new FinLensError("操作的原会话或有效期已结束。", undefined, undefined, !!write);
      }
    }
    const sendAttempt = async () => {
      assertCurrent();
      const data = await send(path, schema, { signal, body, key: write?.key, csrf: body ? current.csrfToken : undefined });
      assertCurrent();
      if (check?.accept && !check.accept(data)) {
        throw new FinLensError("服务响应与本次提交的上下文不一致。", undefined, undefined, !!write);
      }
      return data;
    };
    try {
      try {
        return await sendAttempt();
      } catch (error) {
        if (!body || write?.recovered || !accessDenied(error) || !error.detail?.retryable) throw error;
        assertCurrent();
        if (write) write.recovered = true;
        await recoverWrite(current, signal);
        return await sendAttempt();
      }
    } catch (error) {
      if (signal.aborted || started !== epoch) throw error;
      if (sessionRequired(error)) {
        invalidate("session");
        const restored = await ready();
        if (!body) {
          signal.throwIfAborted();
          const readEpoch = epoch;
          try {
            const data = await send(path, schema, { signal });
            signal.throwIfAborted();
            if (readEpoch === epoch && session && sameSession(restored, session)) return data;
          } catch (retryError) {
            if (readEpoch === epoch && accessDenied(retryError) && !reference) invalidate("access");
            throw retryError;
          }
        }
      } else if (accessDenied(error) && !reference) {
        invalidate("access");
      }
      throw error;
    }
  }

  async function mutation<T>(
    path: string, schema: z.ZodType<Envelope<T>>, input: WriteBody, signal: AbortSignal, check?: WriteCheck<T>,
  ) {
    const body = JSON.stringify(input);
    const slot = path + ":" + input.workspaceId + ":" + input.action;
    const previous = writes.get(slot);
    if (previous?.inFlight) throw new FinLensError("该操作正在处理，请稍候。");
    if (previous && previous.body !== body && abandonWrites((write) => write === previous)) check?.onSuperseded?.();
    const retry = previous?.body === body ? previous : undefined;
    if (retry && (retry.blocked || Date.now() >= retry.until)) {
      retry.blocked = true;
      const message = retry.uncertain ? unconfirmedOutcome : "当前操作已停止重试。";
      throw new FinLensError(message + " 请重新确认或修改当前操作后再提交。");
    }
    if (retry?.retryAt && Date.now() < retry.retryAt) {
      throw new FinLensError("操作仍在处理中，请等待退避结束后重试。", undefined, undefined, true, undefined, retry.retryAt);
    }
    const started = epoch;
    const current = retry?.session ?? await ready();
    signal.throwIfAborted();
    if (started !== epoch || !session || !sameSession(current, session)) throw new FinLensError("会话已变化，请重新提交。");
    if (writes.get(slot)?.inFlight) throw new FinLensError("该操作正在处理，请稍候。");
    const write: Write = retry ?? {
      workspaceId: input.workspaceId, operation: input.action, body, key: crypto.randomUUID(), session: current,
      until: Math.min(Date.parse(current.expiresAt), Date.now() + replayMs, check?.until ?? Infinity),
      inFlight: false, uncertain: false, recovered: false, blocked: false,
    };
    writes.set(slot, write);
    write.inFlight = true;
    try {
      if (retry) {
        // Check the current Cookie even if this tab still has an unexpired CSRF token.
        const restored = await refresh();
        signal.throwIfAborted();
        if (!sameSession(current, restored) || writes.get(slot) !== write) {
          throw new FinLensError(unconfirmedOutcome + " 原会话已经变化。");
        }
      }
      const result = await request(path, schema, signal, { body: write.body, write, check });
      if (writes.get(slot) === write) writes.delete(slot);
      return result;
    } catch (error) {
      if (writes.get(slot) !== write) throw error;
      if (retry && accessDenied(error)) {
        invalidate("access");
      } else if (signal.aborted || (error instanceof FinLensError && error.uncertain)) {
        write.uncertain = true;
        write.retryAt = error instanceof FinLensError ? error.retryAt : undefined;
      } else if (error instanceof FinLensError && error.httpStatus === 409 && error.detail?.code === "IDEMPOTENCY_CONFLICT") {
        write.blocked = true;
      } else if (write.uncertain) {
        // A subsequent rejection cannot establish the earlier attempt's outcome.
        write.blocked = error instanceof FinLensError && !!error.detail;
      } else {
        writes.delete(slot);
      }
      throw error;
    } finally {
      write.inFlight = false;
    }
  }
  return {
    onScopeChange(listener: (change: ScopeChange) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    abandonWrites,
    catalog: (signal: AbortSignal) => request(businessRoutes.catalog.path, businessRoutes.catalog.response, signal),
    snapshots: (query: SnapshotQuery, signal: AbortSignal) => {
      const params = new URLSearchParams({ universeId: query.universeId, universeVersion: query.universeVersion });
      if (query.snapshotId) params.set("snapshotId", query.snapshotId);
      return request(businessRoutes.snapshots.path + "?" + params, businessRoutes.snapshots.response, signal,
        { reference: !!query.snapshotId });
    },
    intent: (body: IntentRequest, signal: AbortSignal, check?: WriteCheck<UserIntent>) =>
      mutation(businessRoutes.intent.path, businessRoutes.intent.response, businessRoutes.intent.request.parse(body), signal, check),
    validate: (body: StrategyRequest, signal: AbortSignal) =>
      request(businessRoutes.strategy.path, businessRoutes.strategy.validate, signal,
        { body: JSON.stringify(businessRoutes.strategy.request.parse(body)) }),
    confirm: (body: StrategyRequest, signal: AbortSignal, check?: WriteCheck<ConfirmationData>) =>
      mutation(businessRoutes.strategy.path, businessRoutes.strategy.confirm, businessRoutes.strategy.request.parse(body), signal, check),
    screen: (body: Extract<RunRequest, { action: "screen" }>, signal: AbortSignal, check?: WriteCheck<ScreeningResult>) =>
      mutation(businessRoutes.runs.path, businessRoutes.runs.screen, businessRoutes.runs.request.parse(body), signal, check),
    diff: (body: Extract<RunRequest, { action: "diff" }>, signal: AbortSignal, check?: WriteCheck<StrategyDiff>) =>
      mutation(businessRoutes.runs.path, businessRoutes.runs.diff, businessRoutes.runs.request.parse(body), signal, check),
    evidence: async (runId: Id, code: Code, signal: AbortSignal, evidenceId?: Id) => {
      const path = businessRoutes.evidence.path.replace("[runId]", encodeURIComponent(runId)).replace("[code]", encodeURIComponent(code));
      const data = await request(path + (evidenceId ? "?" + new URLSearchParams({ evidenceId }) : ""),
        businessRoutes.evidence.response, signal, { reference: true });
      if (data.runId !== runId || data.stock.stock.code !== code || data.evidence.some((item) => item.code !== code) ||
        (evidenceId && (data.evidence.length !== 1 || data.evidence[0].id !== evidenceId))) {
        throw new FinLensError("证据与请求的标的或条件不一致。");
      }
      return data;
    },
  };
}

export type WorkspaceApi = ReturnType<typeof workspaceApi>;
