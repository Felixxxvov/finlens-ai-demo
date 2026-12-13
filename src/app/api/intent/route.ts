import { dispatchPlatform } from "@/server/platform/local-runtime";

export const runtime = "nodejs";
export const POST = (request: Request) => dispatchPlatform(request, ({ intent }) => intent(request), true);
