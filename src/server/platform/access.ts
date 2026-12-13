import "server-only";
import type { Id, PoolRef, SnapshotRef } from "@/contracts/dto";
import { fail } from "./errors";

export type AccessSubject = { id: Id; scope: "local" | "review" | "demo"; expiresAt?: number };
export type AccessAction =
  | { kind: "bootstrap" }
  | { kind: "catalog" | "model" }
  | { kind: "read_snapshot" | "screen" | "diff"; universe: PoolRef; snapshot?: SnapshotRef }
  | { kind: "evidence" | "save_summary" | "save_references"; runId: Id; snapshot: SnapshotRef }
  | { kind: "publish_snapshot"; universe: PoolRef };

export interface AccessPolicy {
  can(subject: AccessSubject, action: AccessAction, signal?: AbortSignal): Promise<boolean>;
}

export interface ReviewAdmission {
  admit(request: Request, signal?: AbortSignal): Promise<AccessSubject | null>;
}

// For a loopback shell. Data actions require their own approved policy.
export const localBootstrapAccess: AccessPolicy = {
  async can(subject, action) {
    return subject.scope === "local" && action.kind === "bootstrap";
  },
};

export async function requireAccess(policy: AccessPolicy, subject: AccessSubject, action: AccessAction, signal?: AbortSignal) {
  if (!(await policy.can(subject, action, signal))) {
    throw fail("ACCESS_DENIED", "当前会话没有此操作权限");
  }
}
