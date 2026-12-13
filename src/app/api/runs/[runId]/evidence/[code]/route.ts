import { dataRoutes } from "@/server/screening/runtime";

export const runtime = "nodejs";

export function GET(request: Request, { params }: { params: Promise<{ runId: string; code: string }> }) {
  return dataRoutes.evidence(request, params);
}
