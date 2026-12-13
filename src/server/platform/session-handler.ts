import "server-only";
import { SessionRequestSchema } from "@/contracts/api";
import { localBootstrapAccess, requireAccess, type AccessPolicy, type ReviewAdmission } from "./access";
import type { ServerConfig } from "./config";
import { admitDemo, requireDemo } from "./demo-runtime";
import { fail } from "./errors";
import { jsonError, jsonOk, readJson, requestIdOf, requireContractVersion } from "./http";
import { openReviewRuntime } from "./review-runtime";
import { createSession, csrfToken, encodeSessionCookie, readSession, requireOrigin, subjectOf } from "./session";
import { budgets, withDeadline } from "./timeout";

export function createSessionHandler(
  load: () => ServerConfig,
  open: (config: ServerConfig) => { access: AccessPolicy & ReviewAdmission } | undefined = openReviewRuntime,
) {
  return async (request: Request) => {
    const requestId = requestIdOf(request);
    try {
      return await withDeadline(async (signal) => {
        requireContractVersion(request);
        const config = load();
        requireOrigin(request, config);
        await readJson(request, SessionRequestSchema, signal, config.mode === "demo" ? 128 : undefined);
        let session = readSession(request, config);
        if (config.mode === "review") {
          const review = open(config);
          if (!review) throw fail("ACCESS_DENIED", "评审入口尚未配置");
          if (!session) {
            const subject = await review.access.admit(request, signal);
            if (!subject) throw fail("ACCESS_DENIED", "需要有效的评审授权");
            session = createSession(config, subject);
          }
          // Even a signed cookie must still refer to a current admission record.
          await requireAccess(review.access, subjectOf(session), { kind: "bootstrap" }, signal);
        } else if (config.mode === "demo") {
          requireDemo(config);
          session ??= createSession(config, await admitDemo(request, config, signal));
          requireDemo(config);
        } else {
          session ??= createSession(config);
          await requireAccess(localBootstrapAccess, subjectOf(session), { kind: "bootstrap" }, signal);
        }
        return jsonOk(requestId, {
          csrfToken: csrfToken(session, config),
          expiresAt: new Date(session.expires * 1000).toISOString(),
        }, encodeSessionCookie(session, config));
      }, budgets.read, request.signal);
    } catch (error) {
      return jsonError(requestId, error);
    }
  };
}
