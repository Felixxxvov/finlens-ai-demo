import "server-only";
import { headers } from "next/headers";
import { loadServerConfig } from "./config";
import { readSession } from "./session";

export async function demoPageAccess() {
  if (process.env.FINLENS_MODE !== "demo") return;
  const config = loadServerConfig();
  const request = new Request(config.origin, { headers: await headers() });
  const session = readSession(request, config);
  return {
    open: !!config.demo && Date.now() < config.demo.expiresAt,
    modelReady: !!config.deepSeekApiKey,
    session: session && { id: session.sessionId, expiresAt: session.expires * 1000 },
  };
}
