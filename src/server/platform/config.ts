import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { netlifyDeployment } from "../../../netlify/deployment.mjs";

const configuration = z.strictObject({
  mode: z.enum(["local", "review", "demo"]),
  origin: z.url(),
  sessionKey: z.string().min(32).max(512).optional(),
  deepSeekModel: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/).max(100),
  deepSeekApiKey: z.string().min(1).optional(),
  fuyaoApiKey: z.string().min(1).optional(),
});

type Environment = Record<string, string | undefined>;
// Next can instantiate this module in more than one route bundle in the same process.
const localRuntime = globalThis as typeof globalThis & { finlensLocalSessionKey?: string };

export function localFixtureEnabled(env: Environment = process.env) {
  return env.NODE_ENV === "development" && env.NETLIFY !== "true" &&
    (env.FINLENS_MODE ?? "local") === "local" && env.FINLENS_UI_FIXTURE === "1";
}

export function loadServerConfig(env: Environment = process.env) {
  const builtForNetlify = env === process.env && !!netlifyDeployment.id;
  const deployed = builtForNetlify || env.NETLIFY === "true";
  const mode = env.FINLENS_MODE ?? (deployed ? "review" : "local");
  const parsed = configuration.safeParse({
    mode,
    origin: env.FINLENS_ORIGIN ?? "http://127.0.0.1:3000",
    sessionKey: env.FINLENS_SESSION_SECRET || undefined,
    deepSeekModel: env.DEEPSEEK_MODEL || "deepseek-flash",
    deepSeekApiKey: env.DEEPSEEK_API_KEY || undefined,
    fuyaoApiKey: mode === "demo" ? undefined : env.HITHINK_FINANCE_API_KEY || undefined,
  });
  if (!parsed.success) throw new Error("Invalid FinLens server configuration");
  const config = parsed.data;
  const url = new URL(config.origin);
  if (url.origin !== config.origin || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("FINLENS_ORIGIN must be a canonical HTTP(S) origin");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (config.mode === "local" && (deployed || !loopback)) {
    throw new Error("FinLens local mode is limited to loopback development");
  }
  if (config.mode === "review" && (url.protocol !== "https:" || !config.sessionKey)) {
    throw new Error("Review mode requires HTTPS and a server session secret");
  }
  const storeName = env.FINLENS_REVIEW_STORE;
  // Require an explicit production deploy and an isolated, deploy-scoped store.
  const reviewStore = config.mode === "review" && deployed && env.CONTEXT === "production" &&
    env.FINLENS_REVIEW_ENABLED === "1" && /^[a-z0-9-]{1,48}$/.test(storeName ?? "") ? storeName : undefined;
  const demoCode = env.FINLENS_DEMO_ACCESS_CODE;
  const demoCutoff = env.FINLENS_DEMO_EXPIRES_AT;
  const demoExpires = demoCutoff && z.iso.datetime().safeParse(demoCutoff).success ? Date.parse(demoCutoff) : 0;
  const demoLocal = !deployed && loopback && env.FINLENS_DEMO_LOOPBACK === "1";
  const demoNetlify = deployed && (builtForNetlify ? netlifyDeployment.production : env.CONTEXT === "production") &&
    url.protocol === "https:" && !loopback;
  const demoDeployId = builtForNetlify ? netlifyDeployment.id : env.DEPLOY_ID;
  const demo = config.mode === "demo" && config.sessionKey && demoExpires &&
    demoCode && /^[A-Za-z0-9_-]{32,128}$/.test(demoCode) && (demoLocal || (demoNetlify && demoDeployId))
    ? { accessCode: demoCode, expiresAt: Math.floor(demoExpires / 1000) * 1000, loopback: demoLocal,
      deployId: demoLocal ? "loopback" : demoDeployId! }
    : undefined;
  const sessionKey = config.sessionKey ?? (localRuntime.finlensLocalSessionKey ??= randomBytes(32).toString("hex"));
  return {
    ...config,
    // Only the local signing key is ephemeral. Session/authorization state is never stored here.
    sessionKey,
    reviewStore,
    demo,
    secureCookie: url.protocol === "https:",
  };
}
export type ServerConfig = ReturnType<typeof loadServerConfig>;
