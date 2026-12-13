"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import type { Counts, FinancialSnapshot, SourceRef, StockVerdict, Verdict } from "@/contracts/dto";
import { dataLabel, provider, reason, stockVerdict, time, verdict } from "./labels";
import styles from "./finlens.module.css";

export const stockStates: StockVerdict[] = ["included", "excluded", "pending"];

export function Shell({ page, fixture, dirty, children }: {
  page: "workbench" | "saved"; fixture: boolean; dirty?: boolean; children: ReactNode;
}) {
  const leave = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (fixture) console.info("[FinLens UI] Fixture mode · synthetic test API");
  }, [fixture]);
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  return <div className={styles.shell}>
    <a href="#finlens-main" className={styles.skip}>跳到主要内容</a>
    <header className={styles.mast}>
      <div className={styles.mastInner}>
        <Link href="/workbench" className={styles.brand} aria-label="FinLens AI 策略工作台">
          <span className={styles.mark} aria-hidden="true"><i /><i /><i /></span> FinLens <strong>AI</strong>
        </Link>
        <nav aria-label="主要导航" className={styles.nav}>
          <Link href="/workbench" aria-current={page === "workbench" ? "page" : undefined}>策略工作台</Link>
          <Link href="/saved" aria-current={page === "saved" ? "page" : undefined}
            onNavigate={(event) => { if (dirty) { event.preventDefault(); leave.current?.showModal(); } }}>我的策略</Link>
        </nav>
        {fixture && <span className={styles.fixture}>Fixture · 合成测试</span>}
      </div>
    </header>
    <main id="finlens-main" className={styles.container}>{children}</main>
    <footer className={styles.footer}>FinLens AI · 策略研究结果由规则与数据生成，仅供研究参考。</footer>
    <dialog ref={leave} className={styles.modal} aria-labelledby="leave-title">
      <h2 id="leave-title">离开当前工作台？</h2>
      <p>当前有未执行的修改。离开后将放弃这些修改。</p>
      <div className={styles.actions}>
        <button type="button" autoFocus onClick={() => leave.current?.close()}>留在工作台</button>
        <Link className={styles.button} href="/saved" onNavigate={() => leave.current?.close()}>继续并放弃修改</Link>
      </div>
    </dialog>
  </div>;
}

export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "error" | "info" | "success" | "warning" }) {
  return <div className={styles.notice} data-tone={tone} role={tone === "error" ? "alert" : "status"}>{children}</div>;
}

export function Tag({ state }: { state: StockVerdict | Verdict }) {
  const text = state in stockVerdict ? stockVerdict[state as StockVerdict] : verdict[state as Verdict];
  return <span className={styles.tag} data-state={state}>{text}</span>;
}

export function CountStrip({ counts, before }: { counts: Counts; before?: Counts }) {
  return <div className={styles.countStrip}>
    {stockStates.map((state) => <div key={state} data-state={state}>
      <span>{stockVerdict[state]}</span>
      <strong>{before ? <><span className={styles.previous}>{before[state]}</span> <span className={styles.arrow}>→</span> </> : null}{counts[state]}</strong>
    </div>)}
  </div>;
}

export function Source({ source }: { source: SourceRef }) {
  return <span>{provider[source.provider]} · {source.url
    ? <a href={source.url} target="_blank" rel="noopener noreferrer">{source.locator}</a>
    : source.locator}</span>;
}

export function Facts({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className={styles.facts}>{entries.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value ?? "未提供"}</dd></div>)}</dl>;
}

export function SnapshotFacts({ snapshot, compact = false }: { snapshot: FinancialSnapshot; compact?: boolean }) {
  const freshness = { current_eod: "当前日末", historical_as_of: "历史时点", stale: "已过期", unknown: "新鲜度未核实" };
  return <Facts entries={[
    ["行情日", snapshot.quoteDate], ["报告期", snapshot.financePeriodEnd],
    ["披露截止", time(snapshot.disclosureCutoff)], ["取数时间", time(snapshot.capturedAt)],
    ["数据类型", dataLabel[snapshot.dataLabel] + " · " + freshness[snapshot.freshness]],
    ...(compact ? [] : [
      ["快照版本", <code key="id" title={snapshot.ref.hash}>{snapshot.ref.id}</code>],
      ["复算状态", snapshot.reproducible ? "可复算" : "不可复算"],
      ["复权 / 日历", "前复权 · " + snapshot.adjustmentVersion + " / " + snapshot.calendarVersion],
      ["指标 / 归一化", snapshot.metricVersion + " / " + snapshot.normalizerVersion],
    ] as [string, ReactNode][]),
    ["来源", snapshot.sources.map((item) => <span className={styles.line} key={item.provider + item.locator}><Source source={item} /></span>)],
    ...(snapshot.reason ? [["快照限制", reason[snapshot.reason]] as [string, ReactNode]] : []),
    ...(snapshot.readableUntil ? [["授权读取截止", time(snapshot.readableUntil)] as [string, ReactNode]] : []),
  ]} />;
}
