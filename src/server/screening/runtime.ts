import "server-only";
import { dispatchPlatform } from "@/server/platform/local-runtime";

export const dataRoutes = {
  catalog: (request: Request) => dispatchPlatform(request, ({ data }) => data.catalog(request)),
  snapshots: (request: Request) => dispatchPlatform(request, ({ data }) => data.snapshots(request)),
  run: (request: Request) => dispatchPlatform(request, ({ data }) => data.run(request)),
  evidence: (request: Request, params: Promise<unknown>) => dispatchPlatform(request, ({ data }) => data.evidence(request, params)),
};
