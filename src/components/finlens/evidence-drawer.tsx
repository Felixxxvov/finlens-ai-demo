"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { EvidenceData } from "@/contracts/api";
import type { Code, ConditionEvaluation, Id, MetricEvidence, SnapshotRef } from "@/contracts/dto";
import { demoDataNotice } from "@/contracts/demo-label";
import { errorText, FinLensError, referenceClosed, type WorkspaceApi } from "@/client/finlens-api";
import { sameSnapshot } from "@/client/strategy-draft";
import { useDemoScope } from "./demo-gate";
import { basis, displayValue, formula, metricShort, operator, rawState, reason, time, units } from "./labels";
import { Facts, Notice, Source, Tag } from "./ui";
import styles from "./finlens.module.css";

export type EvidenceSelection = {
  runId: string;
  snapshot: SnapshotRef;
  code: Code;
  name: string;
};

export function EvidenceDrawer({ api, selected, close, onUnavailable, onRestricted }: {
  api: WorkspaceApi; selected: EvidenceSelection; close: () => void; onUnavailable: (message: string) => void;
  onRestricted?: (ids: Id[]) => void;
}) {
  const demo = useDemoScope();
  const dialog = useRef<HTMLDialogElement>(null);
  const [overview, setOverview] = useState<EvidenceData>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const unavailable = useEffectEvent((caught: unknown) => onUnavailable(errorText(caught)));
  const restrict = useEffectEvent((evidence: MetricEvidence[]) => {
    const ids = evidence.filter((item) => item.visibility !== "values").map((item) => item.id);
    if (ids.length) onRestricted?.(ids);
  });

  useEffect(() => {
    const current = dialog.current;
    const previous = document.activeElement;
    current?.showModal();
    return () => {
      current?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void api.evidence(selected.runId, selected.code, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      if (data.evidence.some((item) => !sameSnapshot(item.snapshot, selected.snapshot))) {
        throw new FinLensError("证据与运行快照不一致。");
      }
      restrict(data.evidence);
      setOverview(data);
    }).catch((caught: unknown) => {
      if (controller.signal.aborted) return;
      if (referenceClosed(caught)) unavailable(caught);
      else setError(errorText(caught));
    });
    return () => controller.abort();
  }, [api, attempt, selected]);

  const stock = overview?.stock;
  return <dialog className={styles.drawer} ref={dialog} aria-labelledby="evidence-title"
    onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className={styles.drawerInner}>
      <div className={styles.drawerHeader}>
        <div><p className={styles.muted}>逐条件证据</p><h2 id="evidence-title">{selected.name}</h2>
          <p className={styles.inline}><code>{selected.code}</code>{stock && <Tag state={stock.verdict} />}</p></div>
        <button type="button" className={styles.iconButton} aria-label="关闭证据" autoFocus onClick={close}>×</button>
      </div>
      {demo && <Notice tone="warning">{demoDataNotice}</Notice>}
      <Facts entries={[["运行", selected.runId], ["快照", <code key="snapshot" title={selected.snapshot.hash}>{selected.snapshot.id}</code>]]} />
      {!overview && !error && <p role="status">正在读取证据…</p>}
      {error && <Notice tone="error">证据不可访问。{error} <button onClick={() => { setError(""); setAttempt((n) => n + 1); }}>重试证据</button></Notice>}
      {stock?.conditions.map((row) => <EvidenceCard key={row.conditionId} api={api} selected={selected} onUnavailable={onUnavailable}
        onRestricted={onRestricted}
        row={row} summary={overview?.evidence.find((item) => item.id === row.evidenceId && item.metricId === row.metricId)} />)}
    </div>
  </dialog>;
}

function EvidenceCard({ api, selected, row, summary, onUnavailable, onRestricted }: {
  api: WorkspaceApi; selected: EvidenceSelection; row: ConditionEvaluation; summary?: MetricEvidence;
  onUnavailable: (message: string) => void;
  onRestricted?: (ids: Id[]) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<MetricEvidence>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const unavailable = useEffectEvent((caught: unknown) => onUnavailable(errorText(caught)));
  const restrict = useEffectEvent((id: Id) => onRestricted?.([id]));
  const target = "evidence-" + row.conditionId;
  const detailId = summary?.visibility === "values" ? summary.id : undefined;
  useEffect(() => {
    if (!expanded || detail || !detailId) return;
    const controller = new AbortController();
    void api.evidence(selected.runId, selected.code, controller.signal, detailId).then((data) => {
      if (controller.signal.aborted) return;
      const item = data.evidence[0];
      if (!sameSnapshot(item.snapshot, selected.snapshot) || item.metricId !== row.metricId) {
        throw new FinLensError("原字段与当前条件或快照不一致。");
      }
      setDetail(item);
      if (item.visibility !== "values") {
        restrict(item.id);
        setExpanded(false);
      }
    }).catch((caught: unknown) => {
      if (controller.signal.aborted) return;
      if (referenceClosed(caught)) unavailable(caught);
      else setError(errorText(caught));
    });
    return () => controller.abort();
  }, [api, attempt, detail, detailId, expanded, row.metricId, selected]);

  const visible = detail ?? summary;
  const valuesRestricted = !!visible && visible.visibility !== "values";
  const actual = valuesRestricted || !visible ? "原值受限" : displayValue(visible.display, row.unit);
  return <article className={styles.evidenceCard}>
    <div className={styles.split}><h3>{metricShort[row.metricId]}</h3><Tag state={row.verdict} /></div>
    <Facts entries={[["数据实际值", actual], ["执行规则", operator[row.op] + " " + displayValue(row.threshold, row.unit)]]} />
    <p className={styles.basis}>{row.reasons.map((item) => reason[item]).join(" · ")}</p>
    {visible && <>
      <Facts entries={[
        ["口径", basis[visible.basisId] ?? visible.basisId],
        ["公式 / 取值", formula[visible.formulaId] ?? visible.formulaId],
        ["来源", visible.sources.length ? visible.sources.map((item) => <span key={item.provider + item.locator} className={styles.line}><Source source={item} /></span>) : "未提供或受限"],
        ["字段状态", rawState[visible.sourceState] + " · " + { applicable: "适用", not_applicable: "不适用", undetermined: "适用性待验证" }[visible.applicability]],
        ...((visible?.reasons.length ?? 0) ? [["证据说明", visible!.reasons.map((item) => reason[item]).join(" · ")] as [string, string]] : []),
        ["行情日", visible?.quoteDate], ["供应商时点", visible?.providerAsOf && time(visible.providerAsOf)],
        ...(visible?.financial ? [
          ["报告期 / 同比期", [visible.financial.periodEnd, visible.financial.comparisonPeriodEnd].filter(Boolean).join(" / ")],
          ["披露日 / 时刻", visible.financial.disclosedAt ? time(visible.financial.disclosedAt) : visible.financial.disclosedDate ?? "未提供"],
          ["财报版本", visible.financial.filingRevision],
        ] as [string, string][] : []),
        ...(visible?.window ? [
          ["窗口", visible.window.start + " 至 " + visible.window.end],
          ["有效 / 预期", visible.window.validPoints + " / " + visible.window.expectedPoints],
          ["窗口复权版本", visible.window.adjustmentVersion],
        ] as [string, string | undefined][] : []),
      ]} />
      {valuesRestricted && <Notice tone="warning">原字段当前不可查看，页面仅展示本次获准的证据内容。</Notice>}
      {!valuesRestricted && <button type="button" aria-expanded={expanded} aria-controls={target}
        onClick={() => { if (!expanded) setError(""); setExpanded(!expanded); }}>{expanded ? "收起原始字段" : "查看原始字段"}</button>}
      {expanded && <div id={target} className={styles.rawBlock}>
        {error && <Notice tone="error">原字段当前不可查看。{error} <button onClick={() => { setError(""); setAttempt((n) => n + 1); }}>重试原字段</button></Notice>}
        {!detail && !error && <p role="status">正在下钻原始字段…</p>}
        {detail?.visibility === "values" && <>
          <Facts entries={[
            ["计算值", displayValue(detail.calculated, detail.unit)], ["用于比较的值", displayValue(detail.comparisonValue, detail.unit)],
          ]} />
          {detail.inputs?.length ? <ul className={styles.rawList}>{detail.inputs.map((input) => <li key={input.key}>
            <code>{input.field}</code>
            <strong>{input.rawText ? input.rawText + units[input.unit] : displayValue(input.rawValue, input.unit)}</strong>
            <span>{rawState[input.state]}{input.reason && " · " + reason[input.reason]}{input.date && " · " + input.date}</span>
            <Source source={input.source} />
          </li>)}</ul> : <p>本条证据未返回可展示的原始字段。</p>}
        </>}
      </div>}
    </>}
    {!summary && <p className={styles.muted}>原字段与来源等待证据服务返回。</p>}
  </article>;
}
