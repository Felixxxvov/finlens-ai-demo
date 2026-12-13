"use client";

import { useEffect, useRef, useState } from "react";
import type { Workbench } from "@/client/use-workbench";
import { errorText } from "@/client/finlens-api";
import { saveExecuted } from "@/client/saved-strategies";
import { demoDataNotice } from "@/contracts/demo-label";
import type { Code, Id, ScreeningResult, StockVerdict } from "@/contracts/dto";
import { DiffPanel } from "./diff-panel";
import { useDemoScope } from "./demo-gate";
import { EvidenceDrawer, type EvidenceSelection } from "./evidence-drawer";
import { dataLabel, displayValue, metricShort, operator, reason, stockVerdict, time, verdict } from "./labels";
import { CountStrip, Facts, Notice, SnapshotFacts, stockStates, Tag } from "./ui";
import styles from "./finlens.module.css";

export function ResultsPanel({ work, fixture }: { work: Workbench; fixture: boolean }) {
  const [evidence, setEvidence] = useState<EvidenceSelection>();
  const [restricted, setRestricted] = useState<{ runId: string; fields: Set<string> }>();
  const active = work.run;
  const result = active?.result;
  const valueRestricted = (code: Code, id: Id) =>
    !!restricted && restricted.runId === result?.runId && restricted.fields.has(code + ":" + id);
  return <section className={styles.panel + " " + styles.results} aria-labelledby="result-title">
    <div className={styles.panelHead}>
      <div><h2 id="result-title">筛选结果</h2>
        <p>{work.stale ? "上一次执行结果 · 当前版本尚未完成执行" : result ? "查看全池判定、条件实际值与来源。" : "完成策略确认并执行后，查看全池判定。"}</p></div>
      <div className={styles.actions}>
        {result && <span className={styles.tag} data-state={work.stale ? "pending" : "pass"}>{work.stale ? "上一次运行" : "执行完成"}</span>}
        <button className={styles.primary} type="button" disabled={!work.canRun || work.runRetry === "diff"}
          aria-describedby="execute-context" onClick={() => void work.execute("screen")}>
          {work.busy ? "运行中…" : "执行筛选"}
        </button>
      </div>
    </div>
    <div className={styles.panelBody}>
      <p id="execute-context" className={styles.basis}>{work.ready && work.snapshot
        ? "当前绑定 " + work.snapshot.ref.id + " · 行情日 " + work.snapshot.quoteDate + (work.confirmed ? "" : " · 请确认策略")
        : "执行前请选择可用快照并确认策略。"}</p>
      {work.busy && <Notice>正在使用已提交的规则与快照运行…</Notice>}
      {work.runState.status === "error" && <Notice tone="error">本次运行失败。{work.runState.message}
        {result && " 可以继续查看上一次运行。"}</Notice>}
      {!active && !work.busy && work.runState.status !== "error" && <div className={styles.resultEmpty}>
        <span className={styles.emptyMark} aria-hidden="true"><i /><i /><i /></span>
        <h3>等待首次执行</h3>
        <p>确认筛选条件，选择快照，再点击「执行筛选」。</p>
      </div>}
      {active && <RunResults key={active.result.runId} work={work} active={active} fixture={fixture} valueRestricted={valueRestricted} open={(index) => {
        const row = active.result.stocks[index];
        if (row) setEvidence({
          code: row.stock.code, name: row.stock.name, runId: active.result.runId, snapshot: active.result.snapshot,
        });
      }} />}
    </div>
    {evidence && evidence.runId === result?.runId && <EvidenceDrawer api={work.api} selected={evidence}
      onRestricted={(ids) => setRestricted((current) => {
        const fields = new Set(current?.runId === evidence.runId ? current.fields : []);
        for (const id of ids) fields.add(evidence.code + ":" + id);
        return { runId: evidence.runId, fields };
      })}
      close={() => setEvidence(undefined)} onUnavailable={() => { setEvidence(undefined); work.hideRun(); }} />}
  </section>;
}

function RunResults({ work, active, fixture, open, valueRestricted }: {
  work: Workbench; active: NonNullable<Workbench["run"]>; fixture: boolean; open: (index: number) => void;
  valueRestricted: (code: Code, id: Id) => boolean;
}) {
  const { result, snapshot, diff } = active;
  const [view, setView] = useState<"results" | "diff">(diff ? "diff" : "results");
  const [filter, setFilter] = useState<StockVerdict | "all">("included");
  const [query, setQuery] = useState("");
  const [savedName, setSavedName] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const rows = result.stocks.filter(({ stock, verdict }) => search
    ? stock.code.toLocaleLowerCase().includes(search) || stock.name.toLocaleLowerCase().includes(search)
    : filter === "all" || verdict === filter);
  const coverageIssues = result.coverage.some((item) => item.undetermined || item.notApplicable);
  const universe = work.catalogData?.universes.find(({ ref }) => ref.id === result.strategy.universe.id && ref.version === result.strategy.universe.version);

  return <>
    <div className={styles.runMeta}>
      <div className={styles.inline}><strong>{universe?.label ?? result.strategy.universe.id}</strong>
        <span className={styles.context}>{dataLabel[result.dataLabel]}</span></div>
      <p>{result.sampleCount} 只 · 行情日 <b>{snapshot.quoteDate}</b> · 报告期 <b>{snapshot.financePeriodEnd}</b></p>
      <p>披露截止 {time(snapshot.disclosureCutoff)}</p>
      <details className={styles.disclosure}>
        <summary>运行规则、样本版本与数据来源</summary>
        <Facts entries={[
          ["执行时间", time(result.executedAt)], ["样本版本", result.strategy.universe.version],
          ["运行标识 / 引擎", result.runId + " / " + result.engineVersion],
          ["实际执行规则", result.strategy.conditions.map((row) =>
            metricShort[row.metricId] + " " + operator[row.op] + " " + displayValue(row.threshold, row.unit)).join(" AND ")],
        ]} />
        <SnapshotFacts snapshot={snapshot} />
      </details>
    </div>
    <div className={styles.runTools}>
      <SaveRun result={result} fixture={fixture} stale={work.stale} done={setSavedName} />
      <button type="button" disabled={!work.canRun || !!work.diffBlock || work.runRetry === "screen"}
        onClick={() => void work.execute("diff")}>同快照对比</button>
      {work.diffBlock && <span className={styles.basis}>{work.diffBlock}</span>}
    </div>
    {savedName && <Notice tone="success">已保存「{savedName}」。可在「我的策略」继续编辑。</Notice>}
    {diff && <div className={styles.filters} aria-label="结果视图">
      <button aria-pressed={view === "results"} onClick={() => setView("results")}>改后筛选结果</button>
      <button aria-pressed={view === "diff"} onClick={() => setView("diff")}>What-if 差分</button>
    </div>}
    {diff && view === "diff" ? <DiffPanel diff={diff} open={open} valueRestricted={valueRestricted} /> : <>
      <CountStrip counts={result.counts} />
      {result.counts.included === 0 && <Notice>本次无入选。可查看排除和待验证原因。</Notice>}
      <details className={styles.disclosure}>
        <summary>{coverageIssues ? "数据覆盖 · 有不适用或待验证项" : "数据覆盖 · 全部可比较"}</summary>
        <ul className={styles.fragmentList}>{result.coverage.map((item) => <li key={item.metricId}>
          <strong>{metricShort[item.metricId]}</strong>
          <span>可比较 {item.comparable}/{result.sampleCount} · 不适用 {item.notApplicable} · 待验证 {item.undetermined}</span>
        </li>)}</ul>
      </details>
      <div className={styles.searchRow}>
        <div className={styles.filters} aria-label="结果分组">
          <button aria-pressed={filter === "all" && !search} onClick={() => { setFilter("all"); setQuery(""); }}>全池 <span>{result.sampleCount}</span></button>
          {stockStates.map((state) => <button key={state} aria-pressed={filter === state && !search} onClick={() => { setFilter(state); setQuery(""); }}>
            {stockVerdict[state]} <span>{result.counts[state]}</span></button>)}
        </div>
        <input type="search" aria-label="搜索证券名称或代码" placeholder="名称 / 代码" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      {search && <p className={styles.basis}>全池搜索 · {rows.length} 项</p>}
      {!rows.length ? <p className={styles.emptySmall}>{search ? "本次样本中未找到该标的。" : "该分组没有标的。"}</p> : <div className={styles.tableFrame}>
        <table className={styles.table}>
          <thead><tr><th scope="col">证券</th><th scope="col">状态</th><th scope="col">规则判定</th><th scope="col">证据</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.stock.code}>
            <th scope="row"><strong>{row.stock.name}</strong><code>{row.stock.code}</code></th>
            <td><Tag state={row.verdict} /></td>
            <td><ul className={styles.evaluations}>{row.conditions.map((item) => <li key={item.conditionId}>
              <span><strong>{metricShort[item.metricId]}</strong> · {valueRestricted(row.stock.code, item.evidenceId)
                ? "原值受限" : displayValue(item.display, item.unit)} · {verdict[item.verdict]}</span>
              <small>规则 {operator[item.op]} {displayValue(item.threshold, item.unit)} · {item.reasons.map((why) => reason[why]).join("、")}</small>
            </li>)}</ul></td>
            <td><button className={styles.evidenceButton} type="button" aria-label={"查看证据 " + row.stock.name}
              onClick={() => open(result.stocks.indexOf(row))}>查看证据</button></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
  </>;
}

function SaveRun({ result, fixture, stale, done }: { result: ScreeningResult; fixture: boolean; stale: boolean; done: (name: string) => void }) {
  const demo = useDemoScope();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const save = useRef<AbortController | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => () => save.current?.abort(), []);
  return <>
    <button ref={opener} type="button" disabled={!result.saveProjection} onClick={() => dialog.current?.showModal()}>
      保存本次运行
    </button>
    {!result.saveProjection && <span className={styles.basis}>本次运行的保存权限不可用。</span>}
    <dialog ref={dialog} className={styles.modal} aria-labelledby="save-title"
      onCancel={(event) => { if (saving) event.preventDefault(); }} onClose={() => opener.current?.focus()}>
      <h2 id="save-title">{stale ? "保存上一次执行的策略与摘要" : "保存本次运行"}</h2>
      {demo && <Notice tone="warning">{demoDataNotice}。请勿在名称中输入个人敏感信息。</Notice>}
      <p>{time(result.executedAt)} · {result.runId} · {result.snapshot.id}</p>
      <p>{result.strategy.conditions.map((row) =>
        metricShort[row.metricId] + " " + operator[row.op] + " " + displayValue(row.threshold, row.unit)).join(" AND ")}</p>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !name.trim()) return;
        const controller = new AbortController();
        save.current = controller;
        setSaving(true);
        setError("");
        try {
          const saved = await saveExecuted(name, result, fixture, controller.signal, demo);
          if (controller.signal.aborted) return;
          done(saved.name);
          setName("");
          dialog.current?.close();
        } catch (error) {
          if (!controller.signal.aborted) setError(errorText(error));
        } finally {
          if (!controller.signal.aborted) setSaving(false);
        }
      }}>
        <label>策略名称<input autoFocus value={name} maxLength={80} disabled={saving} onChange={(event) => setName(event.target.value)} /></label>
        {error && <Notice tone="error">策略保存失败。{error}</Notice>}
        <div className={styles.actions}>
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>取消</button>
          <button className={styles.primary} disabled={saving || !name.trim()}>{saving ? "保存中…" : "保存策略"}</button>
        </div>
      </form>
    </dialog>
  </>;
}
