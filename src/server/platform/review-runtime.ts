import "server-only";
import { openReviewBlobs } from "./blobs-store";
import type { ServerConfig } from "./config";
import { PrivateReviewAccess, reviewMembershipPrefix } from "./review-access";
import type { PrivateStore } from "./store";
import { publicationWorkspacePrefix, sweepPublicationWorkspaces } from "./workspace-publication";

type ReviewCleanupStore = PrivateStore & { keys(prefix: string, signal?: AbortSignal): AsyncIterable<string> };

export async function sweepExpiredReviewState(store: ReviewCleanupStore, signal?: AbortSignal, now = Date.now) {
  const access = new PrivateReviewAccess(store, now);
  const [erasedMembers, prunedWorkspaces] = await Promise.all([
    access.eraseExpiredMembers(store.keys(reviewMembershipPrefix, signal), signal),
    sweepPublicationWorkspaces(store, store.keys(publicationWorkspacePrefix, signal), signal, now),
  ]);
  return { erasedMembers, prunedWorkspaces };
}

export function openReviewRuntime(config: ServerConfig) {
  if (config.mode !== "review" || !config.reviewStore) return;
  const store = openReviewBlobs(config.reviewStore);
  const access = new PrivateReviewAccess(store);
  return {
    store, access,
    sweepExpiredState: (signal?: AbortSignal) => sweepExpiredReviewState(store, signal),
  };
}
