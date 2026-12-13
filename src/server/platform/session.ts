import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { CSRF_HEADER, WorkspaceIdSchema } from "@/contracts/api";
import { IdSchema } from "@/contracts/dto";
import type { AccessSubject } from "./access";
import type { ServerConfig } from "./config";
import { fail } from "./errors";

const SESSION_COOKIE = "finlens_session";
const REVIEW_SESSION_COOKIE = "__Host-finlens_session";
const DEMO_SESSION_COOKIE = "__Host-finlens_demo";
const SESSION_TTL_SECONDS = 30 * 60;
const SessionSchema = z.strictObject({
  sessionId: z.uuid(),
  subjectId: IdSchema,
  mode: z.enum(["local", "review", "demo"]),
  expires: z.int().positive(),
});
export type Session = z.infer<typeof SessionSchema>;
export type WorkspaceScope = { sessionId: string; subjectId: string; workspaceId: string };

function sign(key: string, domain: string, message: string) {
  return createHmac("sha256", key).update(domain + ":" + message).digest("base64url");
}

function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readUniqueCookie(request: Request, name: string) {
  const matches = request.headers.get("cookie")?.split(";").map((item) => item.trim())
    .filter((item) => item.startsWith(name + "="));
  if (matches?.length === 1) return matches[0].slice(name.length + 1);
}

function cookieName(config: ServerConfig) {
  if (config.mode === "demo") return config.secureCookie ? DEMO_SESSION_COOKIE : "finlens_demo";
  return config.mode === "review" ? REVIEW_SESSION_COOKIE : SESSION_COOKIE;
}

function sessionDomain(config: ServerConfig) {
  return config.mode === "demo" ? `demo-session-v1:${config.demo?.deployId}:${config.origin}` : "session-v1";
}

export function readSession(request: Request, config: ServerConfig, now = Date.now()): Session | undefined {
  const cookie = readUniqueCookie(request, cookieName(config));
  if (!cookie || cookie.length > 1024) return;
  const [encoded, signature, extra] = cookie.split(".");
  if (!encoded || !signature || extra !== undefined ||
      !equal(signature, sign(config.sessionKey, sessionDomain(config), encoded))) return;
  try {
    const session = SessionSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
    if (session.mode === "demo" && (!config.demo || session.expires * 1000 > config.demo.expiresAt)) return;
    if (session.mode === config.mode && session.expires * 1000 > now) return session;
  } catch {
    return;
  }
}

export function createSession(config: ServerConfig, subject?: AccessSubject, now = Date.now()): Session {
  if ((config.mode !== "local" && subject?.scope !== config.mode) || (subject && subject.scope !== config.mode)) {
    throw fail("ACCESS_DENIED", "需要有效的评审授权");
  }
  return {
    sessionId: randomUUID(),
    subjectId: subject ? IdSchema.parse(subject.id) : randomUUID(),
    mode: config.mode,
    expires: Math.min(Math.floor(now / 1000) + SESSION_TTL_SECONDS,
      config.mode === "demo" ? Math.floor((config.demo?.expiresAt ?? 0) / 1000) : Infinity),
  };
}

export function encodeSessionCookie(session: Session, config: ServerConfig, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  const value = payload + "." + sign(config.sessionKey, sessionDomain(config), payload);
  const maxAge = Math.max(0, session.expires - Math.floor(now / 1000));
  const name = cookieName(config);
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secureCookie ? "; Secure" : ""}`;
}

export function requireOrigin(request: Request, config: ServerConfig) {
  // Match the configured public origin. Next may normalize its internal request URL.
  if (request.headers.get("origin") !== config.origin || request.headers.get("sec-fetch-site") === "cross-site") {
    throw fail("ACCESS_DENIED", "请求来源不匹配");
  }
}

export function csrfToken(session: Session, config: ServerConfig) {
  return sign(config.sessionKey, "csrf-v1", `${session.sessionId}:${session.subjectId}:${session.expires}`);
}

export function requireSession(request: Request, config: ServerConfig, write = false) {
  if (write) requireOrigin(request, config);
  const session = readSession(request, config);
  if (!session) throw fail("SESSION_REQUIRED", "会话缺失或已结束，请重新初始化");
  if (write) {
    const token = request.headers.get(CSRF_HEADER);
    if (!token || !equal(token, csrfToken(session, config))) throw fail("ACCESS_DENIED", "写请求校验未通过", true);
  }
  return session;
}

export function subjectOf(session: Session): AccessSubject {
  if (session.mode === "demo") return { id: session.subjectId, scope: session.mode, expiresAt: session.expires * 1000 };
  return { id: session.subjectId, scope: session.mode };
}

export function bindWorkspace(session: Session, workspaceId: string): WorkspaceScope {
  return { sessionId: session.sessionId, subjectId: session.subjectId, workspaceId: WorkspaceIdSchema.parse(workspaceId) };
}
