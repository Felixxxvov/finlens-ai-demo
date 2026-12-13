import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { ConfirmationData, RunRequest, StrategyRequest, ValidationData } from "@/contracts/api";
import type { PoolRef } from "@/contracts/dto";
import { ApiFailure, fail } from "@/server/platform/errors";
import { requestFingerprint } from "@/server/platform/idempotency";
import type { ConfirmationReceipt } from "@/server/platform/workspace-publication";
import { executedRule, samePool, strategyFingerprint, validateStrategy, type StrategyCatalog } from "./validator";
import { StrategyWorkspace, stale } from "./workspace";

export type ConfirmationSession = {
  workspace: StrategyWorkspace;
  signingKey: string;
  catalog: StrategyCatalog;
  authorize: (pool: PoolRef, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  requiresPinnedVerification?: boolean;
};

function required() {
  return fail("CONFIRMATION_REQUIRED", "请确认当前工作台及规则版本后再执行");
}

function token(session: ConfirmationSession, nonce: string, expires: number, fingerprint: string, ruleHash: string) {
  const contents = requestFingerprint({
    scope: session.workspace.scope, nonce, expires, fingerprint, ruleHash,
  });
  const signature = createHmac("sha256", session.signingKey).update("finlens-confirmation-v1:" + contents).digest("base64url");
  return nonce + "." + signature;
}

function matchToken(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function processStrategy(input: StrategyRequest, session: ConfirmationSession,
                                      key?: string): Promise<ValidationData | ConfirmationData> {
  const { workspace, signal } = session;
  const { strategy } = input;
  if (workspace.scope.workspaceId !== input.workspaceId) throw stale();
  await session.authorize(strategy.universe, signal);
  const fingerprint = strategyFingerprint(strategy);
  const nonce = randomUUID();
  const result = await workspace.change((state): { result: ValidationData | ConfirmationData; write?: true } => {
    const replay = input.action === "confirm" && key ? workspace.replay(state, "confirm", key, fingerprint) : undefined;
    const validation = validateStrategy(strategy, { ...session.catalog, currentIntent: state.proposal?.intent });
    const current = state.drafts.find((item) => item.id === strategy.id);
    if (current && (strategy.revision < current.revision ||
        strategy.revision === current.revision && (fingerprint !== current.fingerprint || state.activeDraft !== strategy.id))) {
      throw stale();
    }
    const newVersion = !current || strategy.revision > current.revision || state.activeDraft !== strategy.id;
    if (newVersion) {
      if (!current && state.drafts.length >= 32) throw fail("RATE_LIMIT", "工作台草稿数已达上限，请开启新工作台");
      state.drafts = [...state.drafts.filter((item) => item.id !== strategy.id),
        { id: strategy.id, revision: strategy.revision, fingerprint }];
      state.activeDraft = strategy.id;
      delete state.confirmation;
    }
    if (input.action === "validate" || !validation.valid) return { result: validation, write: newVersion ? true : undefined };
    if (!key) throw fail("BAD_REQUEST", "缺少有效的 Idempotency-Key");
    if (replay) {
      if (replay.result !== state.confirmation?.nonce || state.confirmation.expires <= workspace.now()) throw required();
      return { result: state.confirmation.data };
    }
    if (state.proposal && !samePool(state.proposal.universe, strategy.universe)) throw stale();
    const expires = Math.min(workspace.expires, workspace.now() + 900000);
    const data: ConfirmationData = {
      ...validation,
      confirmation: { token: token(session, nonce, expires, fingerprint, validation.ruleHash),
        expiresAt: new Date(expires).toISOString() },
    };
    workspace.remember(state, "confirm", key, fingerprint, nonce);
    state.confirmation = { nonce, expires, data };
    return { result: data, write: true };
  }, signal);
  if (input.action === "confirm" && !result.valid) throw new ApiFailure({
    code: "STRATEGY_INVALID", message: "请处理规则或意图问题后再确认", retryable: false, issues: result.issues,
  });
  return result;
}

/** Revoke only if the confirmation selected by the trusted caller is still current. */
export function revokeConfirmation(confirmationToken: string, session: ConfirmationSession): Promise<boolean> {
  return session.workspace.change((state) => {
    if (!state.confirmation || !matchToken(confirmationToken, state.confirmation.data.confirmation.token)) {
      return { result: false };
    }
    delete state.confirmation;
    return { result: true, write: true };
  }, session.signal);
}

/** Formal runs call this against the publication port's pinned strategy view. */
export async function verifyConfirmation(input: RunRequest, session: ConfirmationSession): Promise<ConfirmationReceipt> {
  if (session.requiresPinnedVerification) throw required();
  if (session.workspace.scope.workspaceId !== input.workspaceId) throw required();
  const { strategy, confirmationToken } = input;
  await session.authorize(strategy.universe, session.signal);
  const current = await session.workspace.read(session.signal);
  const active = current.drafts.find((item) => item.id === current.activeDraft);
  const confirmation = current.confirmation;
  const fingerprint = strategyFingerprint(strategy);
  if (!confirmation || confirmation.expires <= session.workspace.now() || active?.id !== strategy.id ||
      active.revision !== strategy.revision || active.fingerprint !== fingerprint ||
      (current.proposal && !samePool(current.proposal.universe, strategy.universe))) throw required();

  const valid = validateStrategy(strategy, { ...session.catalog, currentIntent: current.proposal?.intent });
  if (!valid.valid || valid.ruleHash !== confirmation.data.ruleHash ||
      !matchToken(confirmationToken, token(session, confirmation.nonce, confirmation.expires, fingerprint, valid.ruleHash))) {
    throw required();
  }
  session.signal?.throwIfAborted();
  return { strategy: executedRule(strategy), ruleHash: valid.ruleHash, expiresAt: new Date(confirmation.expires).toISOString() };
}
