"use client";

import { useEffect, useRef, useState } from "react";
import type { CatalogData, ConfirmationData, IntentRequest, SnapshotData, ValidationData } from "@/contracts/api";
import type {
  FinancialSnapshot, FragmentDecision, Issue, PoolRef, SavedStrategy, ScreeningResult, SnapshotRef, StrategyCondition, StrategyDiff, UserIntent,
} from "@/contracts/dto";
import { errorText, FinLensError, workspaceApi } from "./finlens-api";
import { readSaved, type DemoSaveScope } from "./saved-strategies";
import {
  atExpiry, changedThresholds, createDraft, draftIssues, editDraft, emptyDraft, samePool, sameSnapshot, snapshotReady, unlinkCondition, type Draft,
} from "./strategy-draft";

type State<T> = { status: "idle" | "loading" } | { status: "ok"; data: T } | { status: "error"; message: string };
type ActiveRun = { result: ScreeningResult; snapshot: FinancialSnapshot; diff?: StrategyDiff };
const idle = { status: "idle" } as const;

function createRequestSlot() {
  let current: AbortController | undefined;
  return {
    start() {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      return controller.signal;
    },
    cancel() {
      current?.abort();
      current = undefined;
    },
  };
}

function message(error: unknown) {
  return { status: "error", message: errorText(error) } as const;
}

export function useWorkbench(savedId: string | undefined, fixture: boolean, demo?: DemoSaveScope) {
  const [api] = useState(workspaceApi);
  const workspace = useRef<string | null>(null);
  const [intentSlot] = useState(createRequestSlot);
  const [confirmSlot] = useState(createRequestSlot);
  const [runSlot] = useState(createRequestSlot);
  const [validationSlot] = useState(createRequestSlot);
  const [catalog, setCatalog] = useState<State<CatalogData>>({ status: "loading" });
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [snapshotAttempt, setSnapshotAttempt] = useState(0);
  const [validationAttempt, setValidationAttempt] = useState(0);
  const [snapshots, setSnapshots] = useState<State<SnapshotData>>({ status: "loading" });
  const [snapshotId, setSnapshotId] = useState("");
  const unavailableSnapshot = useRef<SnapshotRef | undefined>(undefined);
  const [blockedSnapshots, setBlockedSnapshots] = useState<string[]>([]);
  const [chooseSnapshot, setChooseSnapshot] = useState(false);
  const [saved, setSaved] = useState<SavedStrategy>();
  const [savedError, setSavedError] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [text, setText] = useState("");
  const [proposal, setProposal] = useState<UserIntent>();
  const [intentStatus, setIntentStatus] = useState<State<never>>(idle);
  const [steadyIssues, setSteadyIssues] = useState<Issue[]>([]);
  const [validation, setValidation] = useState<State<ValidationData>>(idle);
  const [confirmation, setConfirmation] = useState<State<ConfirmationData>>(idle);
  const [runState, setRunState] = useState<State<never>>(idle);
  const [run, setRun] = useState<ActiveRun>();
  const [runRetry, setRunRetry] = useState<"screen" | "diff">();
  const [scopeMessage, setScopeMessage] = useState("");
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [accessBlocked, setAccessBlocked] = useState(false);
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [dirty, setDirty] = useState(false);

  const poolId = draft?.strategy.universe.id;
  const poolVersion = draft?.strategy.universe.version;
  const reference = saved?.summary.references?.snapshot;
  const restoredWithoutReference = !!saved && !reference;
  const snapshot = snapshots.status === "ok" ? snapshots.data.snapshots.find((item) => item.ref.id === snapshotId) : undefined;
  const ready = !!snapshot && snapshotReady(snapshot) && !blockedSnapshots.includes(snapshotKey(snapshot)) &&
    snapshot.metricVersion === draft?.strategy.metricVersion &&
    !!draft && samePool(snapshot.universe, draft.strategy.universe);
  const confirmed = confirmation.status === "ok";
  const catalogData = catalog.status === "ok" ? catalog.data : undefined;
  const universe = catalogData?.universes.find((item) => item.ref.id === poolId && item.ref.version === poolVersion);

  useEffect(() => {
    workspace.current ??= crypto.randomUUID();
    const unsubscribe = api.onScopeChange(({ reason, uncertain }) => {
      intentSlot.cancel();
      confirmSlot.cancel();
      runSlot.cancel();
      validationSlot.cancel();
      workspace.current = crypto.randomUUID();
      setWorkspaceVersion((version) => version + 1);
      setDraft((current) => current && detachedDraft(current));
      setProposal(undefined);
      setIntentStatus(idle);
      setSteadyIssues([]);
      setConfirmation(idle);
      setValidation({ status: "loading" });
      setRun(undefined);
      setRunState(idle);
      setRunRetry(undefined);
      setSnapshotId("");
      unavailableSnapshot.current = undefined;
      setChooseSnapshot(true);
      setBlockedSnapshots([]);
      setSnapshots({ status: "loading" });
      if (uncertain) setUnknownOutcome(true);
      const status = reason === "session" ? "会话已结束或发生变化。规则已保留，请重试目录并重新确认。"
        : "当前访问权限受限。受保护的结果和证据已关闭。";
      setScopeMessage(status);
      setAccessBlocked(true);
      setCatalog({ status: "error", message: status });
    });
    return () => {
      unsubscribe();
      intentSlot.cancel(); confirmSlot.cancel(); runSlot.cancel(); validationSlot.cancel();
    };
  }, [api, confirmSlot, intentSlot, runSlot, validationSlot]);

  useEffect(() => {
    if (accessBlocked) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      if (savedId) {
        try {
          const record = readSaved(fixture, demo).find((item) => item.id === savedId);
          if (!record) throw new FinLensError("找不到这条已保存策略。");
          const restored = createDraft({ ...record.strategy, id: crypto.randomUUID(), revision: 1 }, "saved");
          setSaved((current) => current ?? record);
          setSavedError("");
          setDraft((current) => current ?? restored);
        } catch (error) {
          setSavedError(errorText(error));
        }
      }
      return api.catalog(controller.signal);
    }).then((data) => {
      if (controller.signal.aborted) return;
      if (data.universes.some((item) => (item.dataLabel === "fixture") !== fixture)) {
        throw new FinLensError("样本来源与当前工作台环境不一致。");
      }
      setCatalog({ status: "ok", data });
      const defaultPool = data.universes[0];
      if (defaultPool) {
        const initial = emptyDraft(defaultPool.ref, data.metricVersion);
        setDraft((current) => current ?? initial);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setCatalog(message(error));
    });
    return () => controller.abort();
  }, [accessBlocked, api, catalogAttempt, demo, fixture, savedId]);

  useEffect(() => {
    if (accessBlocked || !poolId || !poolVersion) return;
    const controller = new AbortController();
    const pool = { id: poolId, version: poolVersion };
    void api.snapshots({ universeId: poolId, universeVersion: poolVersion }, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      if (data.snapshots.some((item) => !samePool(item.universe, pool) || (item.dataLabel === "fixture") !== fixture)) {
        throw new FinLensError("快照来源或样本版本与当前策略不一致。");
      }
      setSnapshots({ status: "ok", data });
      const recovering = unavailableSnapshot.current;
      const preferred = recovering ? data.snapshots.find((item) => sameSnapshot(item.ref, recovering) && snapshotReady(item))
        : chooseSnapshot ? undefined : reference
        ? data.snapshots.find((item) => sameSnapshot(item.ref, reference) && snapshotReady(item))
        : restoredWithoutReference ? undefined
          : data.snapshots.find((item) => item.ref.id === data.latestReadyId && snapshotReady(item));
      setSnapshotId(preferred?.ref.id ?? "");
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setSnapshots(message(error));
    });
    return () => controller.abort();
  }, [accessBlocked, api, chooseSnapshot, fixture, poolId, poolVersion, reference, restoredWithoutReference, snapshotAttempt]);

  useEffect(() => {
    const workspaceId = workspace.current;
    if (accessBlocked || !universe || !draft || !workspaceId || draftIssues(draft).length) return;
    const signal = validationSlot.start();
    const timer = window.setTimeout(() => {
      void api.validate({ action: "validate", workspaceId, strategy: draft.strategy }, signal).then((data) => {
        if (!signal.aborted) setValidation({ status: "ok", data });
      }).catch((error: unknown) => {
        if (!signal.aborted) setValidation(message(error));
      });
    }, 280);
    return () => { window.clearTimeout(timer); validationSlot.cancel(); };
  }, [accessBlocked, api, draft, universe, validationAttempt, validationSlot, workspaceVersion]);

  useEffect(() => {
    if (confirmation.status !== "ok") return;
    return atExpiry(confirmation.data.confirmation.expiresAt, () => {
      if (api.abandonWrites((write) => write.operation === "screen" || write.operation === "diff")) setUnknownOutcome(true);
      runSlot.cancel();
      setRunRetry(undefined);
      setRunState((current) => current.status === "loading" ? idle : current);
      setConfirmation({ status: "error", message: "策略确认已到期，请重新确认。" });
    });
  }, [api, confirmation, runSlot]);

  useEffect(() => {
    if (!run?.snapshot.readableUntil) return;
    return atExpiry(run.snapshot.readableUntil, () => {
      if (api.abandonWrites((write) => write.operation === "diff")) {
        runSlot.cancel();
        setUnknownOutcome(true);
        setRunState(idle);
      }
      setRun(undefined);
      setScopeMessage("上一次运行的证据访问已到期。");
      setRunRetry((current) => current === "diff" ? undefined : current);
    });
  }, [api, run, runSlot]);

  function clearIntentRequest() {
    intentSlot.cancel();
    setIntentStatus(idle);
  }

  function abandon(predicate?: Parameters<typeof api.abandonWrites>[0]) {
    if (api.abandonWrites(predicate)) setUnknownOutcome(true);
  }

  function updateText(value: string) {
    if (value === text) return;
    abandon((write) => write.operation === "parse" || write.operation === "clarify");
    clearIntentRequest();
    setText(value);
    setProposal(undefined);
    setDirty(true);
  }

  function replaceDraft(next: Draft) {
    abandon();
    clearIntentRequest();
    confirmSlot.cancel();
    validationSlot.cancel();
    runSlot.cancel();
    setDraft(next);
    setSteadyIssues([]);
    setConfirmation(idle);
    setValidation({ status: "loading" });
    setRunRetry(undefined);
    setRunState((current) => current.status === "loading" ? idle : current);
    setDirty(true);
  }

  function edit(rows: StrategyCondition[], thresholds?: Draft["thresholds"], decisions?: FragmentDecision[]) {
    if (draft) replaceDraft(editDraft(draft, rows, thresholds, decisions));
  }

  function selectPool(ref: PoolRef) {
    if (!draft || !catalogData || samePool(draft.strategy.universe, ref)) return;
    const conditions = draft.strategy.conditions.map(unlinkCondition);
    const next = emptyDraft(ref, catalogData.metricVersion);
    replaceDraft({ ...next, strategy: { ...next.strategy, conditions }, thresholds: draft.thresholds });
    setProposal(undefined);
    unavailableSnapshot.current = undefined;
    setSnapshotId("");
    setSnapshots({ status: "loading" });
  }

  function useCurrentMetricVersion() {
    if (!draft || !catalogData) return;
    const conditions = draft.strategy.conditions.map(unlinkCondition);
    const next = emptyDraft(draft.strategy.universe, catalogData.metricVersion);
    replaceDraft({ ...next, strategy: { ...next.strategy, conditions }, thresholds: draft.thresholds });
    setProposal(undefined);
  }

  async function ask(answer?: Extract<IntentRequest, { action: "clarify" }>["answer"]) {
    const workspaceId = workspace.current;
    if (!workspaceId || !draft || !universe || !text.trim() || intentStatus.status === "loading" ||
        (answer && "text" in answer && !answer.text.trim())) return;
    const question = proposal?.clarification;
    if (answer && (!proposal || !question)) return;
    const body: IntentRequest = answer && proposal && question
      ? { action: "clarify", workspaceId, intentId: proposal.id, revision: proposal.revision, questionId: question.id, answer }
      : { action: "parse", workspaceId, universe: universe.ref, text };
    const signal = intentSlot.start();
    setIntentStatus({ status: "loading" });
    try {
      const data = await api.intent(body, signal, {
        onSuperseded: () => setUnknownOutcome(true),
        accept: (data) =>
          (data.origin !== "fixture" || fixture) &&
          data.originalText === (body.action === "parse" ? body.text : proposal?.originalText) &&
          (body.action === "parse" || (data.id === body.intentId && data.revision > body.revision)) &&
          (!data.draft || (samePool(data.draft.universe, universe.ref) && data.draft.metricVersion === catalogData?.metricVersion &&
            data.draft.intent?.id === data.id && data.draft.intent.revision === data.revision)),
      });
      if (signal.aborted) return;
      abandon();
      confirmSlot.cancel();
      setConfirmation(idle);
      setRunRetry(undefined);
      setProposal(data);
      setIntentStatus(idle);
      setDirty(true);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof FinLensError && error.uncertain) {
        confirmSlot.cancel();
        setConfirmation(idle);
        abandon((write) => write.operation === "screen" || write.operation === "diff" || write.operation === "confirm");
        setRunRetry(undefined);
      }
      setIntentStatus(message(error));
    }
  }

  function acceptProposal() {
    if (!proposal || !draft || !catalogData) return;
    const proposed = proposal.draft ?? {
      ...emptyDraft(draft.strategy.universe, catalogData.metricVersion).strategy,
      intent: { id: proposal.id, revision: proposal.revision, decisions: [] },
    };
    replaceDraft(createDraft(proposed, "proposal", proposal));
    setProposal(undefined);
  }

  function manual() {
    const intent = proposal ?? draft?.intent;
    if (draft && intent) {
      const sameIntent = draft.strategy.intent?.id === intent.id && draft.strategy.intent.revision === intent.revision;
      const conditions = sameIntent ? draft.strategy.conditions : draft.strategy.conditions.map(unlinkCondition);
      const next = sameIntent ? draft : {
        ...draft, intent,
        strategy: {
          ...draft.strategy, conditions,
          intent: { id: intent.id, revision: intent.revision, decisions: [] },
        },
      };
      replaceDraft({ ...editDraft(next, conditions), source: "manual" });
    } else {
      abandon((write) => write.operation === "parse" || write.operation === "clarify");
      clearIntentRequest();
    }
    setProposal(undefined);
  }

  function startNewWorkspace() {
    if (!draft) return;
    workspace.current = crypto.randomUUID();
    setWorkspaceVersion((version) => version + 1);
    replaceDraft(detachedDraft(draft));
    setProposal(undefined);
    setRun(undefined);
    setScopeMessage("已开启新工作台。现有规则可以继续编辑，请重新确认后执行。");
  }

  const issues = draft ? [...draftIssues(draft), ...steadyIssues, ...(validation.status === "ok" ? validation.data.issues : [])] : [];
  const ruleVersionReady = !!universe && draft?.strategy.metricVersion === catalogData?.metricVersion;
  const canConfirm = !!draft && ruleVersionReady && validation.status === "ok" && validation.data.valid &&
    !issues.length && !proposal && intentStatus.status !== "loading" &&
    confirmation.status !== "loading" && !confirmed && runState.status !== "loading";

  async function confirm() {
    const workspaceId = workspace.current;
    if (!workspaceId || !draft || !canConfirm || validation.status !== "ok") return;
    const signal = confirmSlot.start();
    setConfirmation({ status: "loading" });
    try {
      const data = await api.confirm({ action: "confirm", workspaceId, strategy: draft.strategy }, signal, { accept: (data) =>
        data.ruleHash === validation.data.ruleHash && Date.parse(data.confirmation.expiresAt) > Date.now(),
      });
      if (signal.aborted) return;
      abandon((write) => write.operation === "screen" || write.operation === "diff");
      setRunRetry(undefined);
      setConfirmation({ status: "ok", data });
    } catch (error) {
      if (signal.aborted) return;
      setSteadyIssues(error instanceof FinLensError ? error.detail?.issues ?? [] : []);
      setConfirmation(message(error));
    }
  }

  const busy = runState.status === "loading";
  const canRun = confirmed && ready && !!universe && !busy && !proposal && intentStatus.status !== "loading";
  const changes = run && draft ? changedThresholds(run.result.strategy, draft.strategy) : null;
  const diffBlock = !run ? "请先完成一次筛选作为基准。"
    : !snapshot || !sameSnapshot(run.result.snapshot, snapshot.ref) ? "请选择基准运行的同一快照。"
    : !snapshot.reproducible ? "当前快照无法复算。"
    : changes === null ? "策略结构或范围已变化，请执行普通筛选。"
    : changes.length !== 1 ? "同快照对比需要且仅允许修改一条阈值。"
    : !confirmed ? "请确认修改后的策略。"
    : !ready ? "当前快照不可用于执行。"
    : "";
  const stale = !!run && (!snapshot || !sameSnapshot(run.result.snapshot, snapshot.ref) || changes === null ||
    changes.length > 0 || !draft || draft.strategy.id !== run.result.strategy.id ||
    draft.strategy.revision !== run.result.strategy.revision || !!proposal || runState.status === "error" || busy);

  async function execute(action: "screen" | "diff") {
    const workspaceId = workspace.current;
    if (!canRun || (runRetry && action !== runRetry) || !workspaceId || !draft || !snapshot || confirmation.status !== "ok") return;
    if (action === "diff" && (!run || diffBlock)) return;
    if (Date.parse(confirmation.data.confirmation.expiresAt) <= Date.now()) {
      abandon((write) => write.operation === "screen" || write.operation === "diff");
      setConfirmation({ status: "error", message: "策略确认已到期，请重新确认。" });
      return;
    }
    if (!snapshotReady(snapshot)) {
      abandon((write) => write.operation === "screen" || write.operation === "diff");
      setSnapshotId("");
      setChooseSnapshot(true);
      setRunState({ status: "error", message: "当前快照已到期，请重新选择。" });
      return;
    }
    clearIntentRequest();
    const signal = runSlot.start();
    setRunState({ status: "loading" });
    const input = { workspaceId, strategy: draft.strategy, confirmationToken: confirmation.data.confirmation.token, snapshot: snapshot.ref };
    const until = Math.min(Date.parse(confirmation.data.confirmation.expiresAt),
      snapshot.readableUntil ? Date.parse(snapshot.readableUntil) : Infinity);
    const acceptsRun = (result: ScreeningResult) =>
      sameSnapshot(result.snapshot, snapshot.ref) && result.dataLabel === snapshot.dataLabel &&
      result.ruleHash === confirmation.data.ruleHash && result.strategy.id === draft.strategy.id &&
      result.strategy.revision === draft.strategy.revision && samePool(result.strategy.universe, draft.strategy.universe) &&
      result.strategy.metricVersion === draft.strategy.metricVersion && changedThresholds(result.strategy, draft.strategy)?.length === 0;
    const difference = changes?.[0];
    try {
      const diff = action === "diff" && run ? await api.diff({ ...input, action, baseRunId: run.result.runId }, signal, {
        until, accept: (diff) => acceptsRun(diff.after) && diff.baseRunId === run.result.runId &&
          sameSnapshot(diff.snapshot, snapshot.ref) && !!difference &&
          diff.changedConditionId === difference.id && diff.afterThreshold === difference.threshold &&
          diff.beforeThreshold === run.result.strategy.conditions.find((row) => row.id === difference.id)?.threshold,
      }) : undefined;
      const result = diff?.after ?? await api.screen({ ...input, action: "screen" }, signal, { until, accept: acceptsRun });
      if (signal.aborted) return;
      unavailableSnapshot.current = undefined;
      setRunRetry(undefined);
      setRun({ result, snapshot, diff });
      setRunState(idle);
      setDirty(false);
    } catch (error) {
      if (signal.aborted) return;
      const conflict = error instanceof FinLensError && error.httpStatus === 409 ? error.detail?.code : undefined;
      const unavailable = error instanceof FinLensError && error.httpStatus === 503 && error.detail?.code === "SNAPSHOT_UNAVAILABLE";
      const uncertain = error instanceof FinLensError && error.uncertain;
      if (["CONFIRMATION_REQUIRED", "STALE_CONTEXT", "IDEMPOTENCY_CONFLICT"].includes(conflict ?? "")) {
        abandon((write) => write.operation === "screen" || write.operation === "diff");
        setRunRetry(undefined);
        setConfirmation({ status: "error", message: "当前确认已失效，请重新确认策略。" });
      } else if (conflict === "SNAPSHOT_STALE") {
        unavailableSnapshot.current = undefined;
        abandon((write) => write.operation === "screen" || write.operation === "diff");
        setBlockedSnapshots((items) => [...items, snapshotKey(snapshot)]);
        setChooseSnapshot(true);
        setSnapshotId("");
        setSnapshots({ status: "loading" });
        setSnapshotAttempt((count) => count + 1);
        setConfirmation({ status: "error", message: "请选择可用快照并重新确认策略。" });
        setRunRetry(undefined);
      } else if (unavailable) {
        unavailableSnapshot.current = snapshot.ref;
        setChooseSnapshot(true);
        setSnapshots({ status: "loading" });
        setSnapshotAttempt((count) => count + 1);
        setRunRetry(uncertain ? action : undefined);
      } else if (uncertain) {
        setRunRetry(action);
      }
      setRunState({ status: "error", message: errorText(error) + (uncertain && conflict !== "BUSY" ? " 本次操作结果待确认。" : "") });
    }
  }

  return {
    api, catalog, catalogData, universe, draft, saved, savedError, reference, text, proposal, intentStatus, snapshots, snapshot,
    snapshotId, ready, validation, confirmation, confirmed, canConfirm, canRun, diffBlock, busy, stale, dirty, issues, run, runState,
    ruleVersionReady, selectPool, useCurrentMetricVersion, updateText, ask, acceptProposal, manual, edit, confirm, execute,
    accessBlocked, scopeMessage, unknownOutcome, runRetry, startNewWorkspace, workspaceVersion, blockedSnapshots,
    hideRun() {
      abandon((write) => write.operation === "screen" || write.operation === "diff");
      runSlot.cancel();
      setRunRetry(undefined);
      setRun(undefined);
      setRunState(idle);
      setConfirmation(idle);
      setScopeMessage("该运行的证据访问已结束。");
    },
    selectSnapshot(id: string) {
      if (id === snapshotId) return;
      const next = snapshots.status === "ok" ? snapshots.data.snapshots.find((item) => item.ref.id === id) : undefined;
      const original = unavailableSnapshot.current;
      if (!next || !original || !sameSnapshot(next.ref, original)) {
        unavailableSnapshot.current = undefined;
        abandon((write) => write.operation === "screen" || write.operation === "diff");
        setRunRetry(undefined);
      }
      runSlot.cancel();
      setSnapshotId(id);
      setDirty(true);
    },
    retryCatalog() {
      setAccessBlocked(false);
      setScopeMessage("");
      setCatalog({ status: "loading" });
      setCatalogAttempt((count) => count + 1);
    },
    retrySnapshots() {
      setSnapshotId("");
      setSnapshots({ status: "loading" });
      setSnapshotAttempt((count) => count + 1);
    },
    retryValidation() {
      setSteadyIssues([]);
      setValidation({ status: "loading" });
      setValidationAttempt((count) => count + 1);
    },
  };
}

function snapshotKey(snapshot: FinancialSnapshot) {
  return snapshot.ref.id + ":" + snapshot.ref.hash;
}

function detachedDraft(draft: Draft): Draft {
  const next = emptyDraft(draft.strategy.universe, draft.strategy.metricVersion);
  return {
    ...next,
    strategy: { ...next.strategy, conditions: draft.strategy.conditions.map(unlinkCondition) },
    thresholds: draft.thresholds,
  };
}

export type Workbench = ReturnType<typeof useWorkbench>;
