import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { CONTRACT_HEADER, CONTRACT_VERSION, IDEMPOTENCY_HEADER, REQUEST_ID_HEADER, RequestIdSchema } from "@/contracts/api";
import { ApiFailure, fail } from "./errors";

export function requestIdOf(request: Request): string {
  const id = RequestIdSchema.safeParse(request.headers.get(REQUEST_ID_HEADER));
  return id.success ? id.data : randomUUID();
}

export function requireContractVersion(request: Request) {
  if (request.headers.get(CONTRACT_HEADER) !== CONTRACT_VERSION) {
    throw fail("UNSUPPORTED_VERSION", "接口版本已变化，请刷新页面");
  }
}

export function readIdempotencyKey(request: Request) {
  const key = RequestIdSchema.safeParse(request.headers.get(IDEMPOTENCY_HEADER));
  if (!key.success) throw fail("BAD_REQUEST", "缺少有效的 Idempotency-Key");
  return key.data;
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const value = schema.safeParse(input);
  if (!value.success) throw fail("BAD_REQUEST", "请求格式不符合接口契约");
  return value.data;
}

export function readQuery<T>(request: Request, schema: z.ZodType<T>): T {
  const query = new URL(request.url).searchParams;
  const entries = Object.fromEntries(query);
  if (Object.keys(entries).length !== query.size) throw fail("BAD_REQUEST", "请勿重复提交查询参数");
  return parse(schema, entries);
}

export async function readJson<T>(request: Request, schema: z.ZodType<T>, signal: AbortSignal, maxBytes = 32768): Promise<T> {
  const type = request.headers.get("content-type")?.split(";")[0].trim();
  if (type !== "application/json" || !request.body) throw fail("BAD_REQUEST", "需要 JSON 请求体");
  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    throw new ApiFailure({ code: "BAD_REQUEST", message: "请求体超出大小限制", retryable: false }, 413);
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = 0;
  let text = "";
  try {
    signal.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        cancel();
        throw new ApiFailure({ code: "BAD_REQUEST", message: "请求体超出大小限制", retryable: false }, 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return parse(schema, JSON.parse(text));
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof ApiFailure) throw error;
    throw fail("BAD_REQUEST", "无法读取 UTF-8 JSON 请求体");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function headersFor(requestId: string) {
  return new Headers({
    "Cache-Control": "private, no-store", [CONTRACT_HEADER]: CONTRACT_VERSION, [REQUEST_ID_HEADER]: requestId,
  });
}

export function jsonOk<T>(requestId: string, data: T, cookie?: string): Response {
  const headers = headersFor(requestId);
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json({ status: "ok", requestId, data }, { headers });
}

export function jsonError(requestId: string, caught: unknown): Response {
  const error = caught instanceof ApiFailure ? caught : fail("INTERNAL", "服务暂时不可用");
  const headers = headersFor(requestId);
  if (error.detail.retryAfterSeconds) headers.set("Retry-After", String(error.detail.retryAfterSeconds));
  return Response.json({ status: "error", requestId, error: error.detail }, { status: error.status, headers });
}
