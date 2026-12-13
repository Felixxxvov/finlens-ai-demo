"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { CatalogData } from "@/contracts/api";
import type { SavedStrategy } from "@/contracts/dto";
import { readSaved } from "@/client/saved-strategies";
import { errorText, FinLensError, workspaceApi } from "@/client/finlens-api";
import { samePool } from "@/client/strategy-draft";
import { useDemoScope } from "./demo-gate";
import { History } from "./history";
import { basis, dataLabel, displayValue, metricShort, operator, time } from "./labels";
import { Notice, Shell } from "./ui";
import styles from "./finlens.module.css";

export function SavedPage({ fixture }: { fixture: boolean }) {
  const demo = useDemoScope();
  const [api] = useState(workspaceApi);
  const [records, setRecords] = useState<SavedStrategy[]>();
  const [selected, setSelected] = useState<string>();
  const [catalog, setCatalog] = useState<CatalogData>();
  const [catalogError, setCatalogError] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [catalogBlocked, setCatalogBlocked] = useState(false);
  const [scopeVersion, setScopeVersion] = useState(0);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    function refresh() {
      try {
        const items = readSaved(fixture, demo).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
        setRecords(items);
        setError("");
      } catch (error) {
        setRecords(undefined);
        setError(errorText(error));
      }
    }
    refresh();
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [attempt, demo, fixture]);

  useEffect(() => api.onScopeChange(({ reason }) => {
    setCatalog(undefined);
    setCatalogError(reason === "access" ? "当前访问权限受限。" : "会话已变化，请重新核查目录。");
    setCatalogBlocked(true);
    setScopeVersion((version) => version + 1);
  }), [api]);

  const hasRecords = !!records?.length;
  useEffect(() => {
    if (!hasRecords || catalogBlocked) return;
    const controller = new AbortController();
    void api.catalog(controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      if (data.universes.some((pool) => (pool.dataLabel === "fixture") !== fixture)) {
        throw new FinLensError("目录来源与当前环境不一致。");
      }
      setCatalog(data);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setCatalogError(errorText(error));
    });
    return () => controller.abort();
  }, [api, catalogAttempt, catalogBlocked, fixture, hasRecords]);

  const current = records?.find((item) => item.id === selected) ?? records?.[0];
  const universe = current && catalog?.universes.find((item) => samePool(item.ref, current.strategy.universe));
  return <Shell page="saved" fixture={fixture && !demo}>
    <div className={styles.pageHead}>
      <div><h1>我的策略</h1><p>{demo ? "当前标签页保存的规则与运行摘要，演示会话到期后失效。" : "当前浏览器中保存的规则与运行摘要，可随时回到工作台继续研究。"}</p></div>
      <Link className={styles.button + " " + styles.primary} href="/workbench">返回工作台</Link>
    </div>
    {error && <Notice tone="error">无法打开策略。{error} <button onClick={() => setAttempt((n) => n + 1)}>重试读取</button></Notice>}
    {hasRecords && !catalog && !catalogError && <Notice>正在读取指标目录和可用样本…</Notice>}
    {hasRecords && catalogError && <Notice tone="error">指标目录不可用。{catalogError}
      <button type="button" onClick={() => {
        setCatalog(undefined);
        setCatalogError("");
        setCatalogBlocked(false);
        setCatalogAttempt((n) => n + 1);
      }}>重试目录</button>
    </Notice>}
    {!records && !error && <Notice>正在读取已保存策略…</Notice>}
    {records?.length === 0 && <div className={styles.panel + " " + styles.resultEmpty}><h2>暂无已保存策略</h2>
      <p>在工作台完成一次筛选并保存后，策略会出现在这里。</p>
      <Link className={styles.button} href="/workbench">打开策略工作台</Link></div>}
    {current && records && <div className={styles.savedGrid}>
      <section className={styles.panel} aria-labelledby="saved-list">
        <div className={styles.panelHead}><h2 id="saved-list">策略列表</h2><span className={styles.context}>{records.length} 条</span></div>
        <ul className={styles.savedList}>{records.map((item) => <li key={item.id}>
          <button type="button" aria-pressed={current.id === item.id} onClick={() => setSelected(item.id)}>
            <strong>{item.name}</strong><span>{catalog?.universes.find((pool) => samePool(pool.ref, item.strategy.universe))?.label ?? item.strategy.universe.id}</span>
            <span>运行 {time(item.summary.executedAt)}</span>
            <span>行情 {item.summary.quoteDate} · {dataLabel[item.summary.dataLabel]}</span>
            <span>入选 {item.summary.counts.included} · 排除 {item.summary.counts.excluded} · 待验证 {item.summary.counts.pending}</span>
            <span>{current.id === item.id ? "快照状态见详情" : item.summary.references ? "历史快照待核查" : "仅保存摘要"}</span>
          </button>
        </li>)}</ul>
      </section>
      <section className={styles.panel} aria-labelledby="saved-detail">
        <div className={styles.panelHead}><div><h2 id="saved-detail">{current.name}</h2><p>保存于 {time(current.savedAt)}</p></div>
          <Link href={"/workbench?saved=" + encodeURIComponent(current.id)} className={styles.button + " " + styles.primary}>继续编辑</Link>
        </div>
        <div className={styles.panelBody}>
          <h3>已保存规则</h3>
          <ul className={styles.savedRules}>{current.strategy.conditions.map((row) => {
            const metric = current.strategy.metricVersion === catalog?.metricVersion
              ? catalog.metrics.find((item) => item.id === row.metricId) : undefined;
            return <li key={row.id}><strong>{metric?.label ?? metricShort[row.metricId]}</strong>
              <code>{operator[row.op]} {displayValue(row.threshold, row.unit)}</code>
              {metric && <span>{basis[metric.basisId] ?? metric.basisId}</span>}</li>;
          })}</ul>
          <p className={styles.basis}>AND · {current.strategy.metricVersion}</p>
          <History key={current.id + ":" + scopeVersion} record={current} api={api} universe={universe}
            disabled={catalogBlocked} />
        </div>
      </section>
    </div>}
  </Shell>;
}
