import "server-only";
import type { IntentRequest } from "@/contracts/api";
import type { UserIntent } from "@/contracts/dto";
import { fail } from "@/server/platform/errors";
import { requestFingerprint } from "@/server/platform/idempotency";
import { busy, stale, type StrategyWorkspace, type WorkspaceState } from "@/server/strategy/workspace";
import { lookupPool, parseProposal, requireCurrentQuestion, type IntentContext } from "./parser";
import type { Proposal } from "./compiler";

function resultId(proposal: Proposal) {
  return proposal.intent.id + "." + proposal.intent.revision;
}

function proposalBasis(state: WorkspaceState) {
  return requestFingerprint([
    state.proposal ? resultId(state.proposal) : null,
    state.drafts.find(({ id }) => id === state.activeDraft) ?? null,
    state.confirmation?.nonce ?? null,
  ]);
}

export async function submitIntent(input: IntentRequest, context: IntentContext, workspace: StrategyWorkspace,
                                   key: string, deadline: number): Promise<UserIntent> {
  const { signal } = context;
  if (workspace.scope.workspaceId !== input.workspaceId) throw stale();
  const fingerprint = requestFingerprint(input);
  const lease = workspace.newLease(key, input.action, fingerprint, deadline);
  const start = await workspace.change((state): {
    result: { replay: UserIntent } | { current?: Proposal; basis: string }; write?: true;
  } => {
    const previous = workspace.replay(state, input.action, key, fingerprint);
    if (previous) {
      if (!state.proposal || previous.result !== resultId(state.proposal) ||
          state.proposal.intent.origin !== context.adapter.origin) throw stale();
      lookupPool(state.proposal.universe, context.pools);
      return { result: { replay: state.proposal.intent } };
    }
    if (state.lease && state.lease.until > workspace.now()) {
      if (state.lease.key === key && state.lease.action === input.action && state.lease.fingerprint !== fingerprint) {
        throw fail("IDEMPOTENCY_CONFLICT", "同一幂等键的请求内容不同");
      }
      throw busy();
    }
    if (input.action === "parse") lookupPool(input.universe, context.pools);
    else requireCurrentQuestion(input, state.proposal);
    if (lease.until <= workspace.now()) throw fail("TIMEOUT", "意图请求已超时，请重试", true);
    state.lease = lease;
    return { result: { current: state.proposal, basis: proposalBasis(state) }, write: true };
  }, signal);
  if ("replay" in start) return start.replay;
  try {
    const proposal = await parseProposal(input, { ...context, current: start.current });
    return await workspace.change((state) => {
      if (state.lease?.nonce !== lease.nonce || lease.until <= workspace.now() ||
          start.basis !== proposalBasis(state)) throw stale();
      state.proposal = proposal;
      delete state.lease;
      delete state.confirmation;
      workspace.remember(state, input.action, key, fingerprint, resultId(proposal));
      return { result: proposal.intent, write: true };
    }, signal);
  } catch (error) {
    // On cancellation the expired lease is ignored. A late provider result cannot commit.
    if (!signal?.aborted) {
      await workspace.change((state) => {
        if (state.lease?.nonce !== lease.nonce) return { result: undefined };
        delete state.lease;
        return { result: undefined, write: true };
      }, signal).catch(() => undefined);
    }
    throw error;
  }
}
