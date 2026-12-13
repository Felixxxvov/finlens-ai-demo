import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { DataAccess } from "@/server/data/repository";
import type { AccessAction, AccessSubject, ReviewAdmission } from "./access";
import { fail } from "./errors";
import { readUniqueCookie } from "./session";
import type { PrivateStore } from "./store";

export const reviewInviteCookie = "__Host-finlens_invite";
const prefix = "review-members-v1/";
const subjectPattern = /^review-[a-f0-9]{64}$/;
const membership = z.strictObject({ state: z.literal("active"), expiresAt: z.int().positive() });
const deleted = { state: "erased" } as const;

export function reviewSubjectId(credential: string) {
  return "review-" + createHash("sha256").update("finlens-review-invite-v1:").update(credential).digest("hex");
}

export class PrivateReviewAccess implements ReviewAdmission, DataAccess {
  constructor(private readonly store: PrivateStore, private readonly now = Date.now) {}

  private async active(subject: AccessSubject, signal?: AbortSignal) {
    if (subject.scope !== "review" || !subjectPattern.test(subject.id)) return false;
    try {
      const entry = await this.store.read(prefix + subject.id, signal);
      const grant = membership.safeParse(entry?.value);
      return grant.success && grant.data.expiresAt > this.now();
    } catch {
      signal?.throwIfAborted();
      return false;
    }
  }

  async admit(request: Request, signal?: AbortSignal): Promise<AccessSubject | null> {
    const credential = readUniqueCookie(request, reviewInviteCookie);
    if (!credential || !/^[A-Za-z0-9_-]{43}$/.test(credential)) return null;
    const subject = { id: reviewSubjectId(credential), scope: "review" } as const;
    return await this.active(subject, signal) ? subject : null;
  }

  async can(subject: AccessSubject, action: AccessAction, signal?: AbortSignal) {
    // The admission record is independent of a financial-data or model grant.
    return (action.kind === "bootstrap" || action.kind === "catalog") && await this.active(subject, signal);
  }

  async readGrant() { return null; }
  async retentionGrant() { return null; }

  async revoke(subjectId: string, signal?: AbortSignal) {
    if (!subjectPattern.test(subjectId)) throw new Error("Invalid review subject");
    const key = prefix + subjectId;
    for (let attempt = 0; attempt < 4; attempt++) {
      const entry = await this.store.read(key, signal);
      if (!entry || !membership.safeParse(entry.value).success) return false;
      const write = await this.store.write(key, { state: "revoked" }, { onlyIfMatch: entry.version }, signal);
      if (write.written) return true;
    }
    throw fail("BUSY", "评审授权正在更新，请稍后重试", true);
  }

  async eraseExpiredMembers(keys: AsyncIterable<string>, signal?: AbortSignal) {
    let erased = 0;
    for await (const key of keys) {
      signal?.throwIfAborted();
      if (!key.startsWith(prefix) || !subjectPattern.test(key.slice(prefix.length))) continue;
      const entry = await this.store.read(key, signal);
      const grant = membership.safeParse(entry?.value);
      if (entry && grant.success && grant.data.expiresAt <= this.now() &&
        (await this.store.write(key, deleted, { onlyIfMatch: entry.version }, signal)).written) erased++;
    }
    return erased;
  }
}

export const reviewMembershipPrefix = prefix;
