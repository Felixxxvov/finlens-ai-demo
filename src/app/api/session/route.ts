import { loadServerConfig } from "@/server/platform/config";
import { createSessionHandler } from "@/server/platform/session-handler";

export const runtime = "nodejs";
export const POST = createSessionHandler(loadServerConfig);
