"use client";

import { useWorkbench } from "@/client/use-workbench";
import { unconfirmedOutcome } from "@/client/finlens-api";
import { useDemoScope } from "./demo-gate";
import { History } from "./history";
import { IntentPanel } from "./intent-panel";
import { ResultsPanel } from "./results-panel";
import { StrategyPanel } from "./strategy-panel";
import { Notice, Shell } from "./ui";
import styles from "./finlens.module.css";

export function WorkbenchPage({ savedId, fixture }: { savedId?: string; fixture: boolean }) {
  const demo = useDemoScope();
  const work = useWorkbench(savedId, fixture, demo);
  const currentStep = work.run && !work.stale ? "证据"
    : work.confirmed ? "执行" : work.draft?.strategy.conditions.length ? "规则" : "意图";
  const historicalUniverse = work.catalogData?.universes.find(({ ref }) =>
    ref.id === work.saved?.strategy.universe.id && ref.version === work.saved?.strategy.universe.version);
  return <Shell page="workbench" fixture={fixture && !demo} dirty={work.dirty}>
    <div className={styles.pageHead}>
      <div><h1>策略工作台</h1><p>将研究意图转为可编辑规则，在固定快照上执行并查看证据。</p></div>
      <ol className={styles.steps} aria-label="当前流程">
        {["意图", "规则", "执行", "证据"].map((step) => <li key={step} aria-current={currentStep === step ? "step" : undefined}>{step}</li>)}
      </ol>
    </div>
    {work.scopeMessage && <Notice tone="warning">{work.scopeMessage}</Notice>}
    {work.unknownOutcome && <Notice tone="warning">{unconfirmedOutcome}</Notice>}
    {work.catalog.status === "loading" && <Notice>正在读取指标目录和可用样本…</Notice>}
    {work.catalog.status === "error" && <Notice tone="error">指标目录不可用。{work.catalog.message}
      <button onClick={work.retryCatalog}>重试目录</button></Notice>}
    {work.catalogData && !work.catalogData.universes.length && <Notice tone="warning">当前没有获准使用的样本。</Notice>}
    {work.savedError && <Notice tone="error">无法打开策略。{work.savedError}</Notice>}
    {work.saved && <section className={styles.panel} aria-labelledby="history-title">
      <div className={styles.panelHead}><div><h2 id="history-title">已保存的运行 · {work.saved.name}</h2>
        <p>已恢复可编辑规则。继续研究需要确认策略并显式执行。</p></div></div>
      <div className={styles.panelBody}><History key={work.workspaceVersion} record={work.saved} api={work.api}
        universe={historicalUniverse} disabled={work.accessBlocked} /></div>
    </section>}
    <IntentPanel key={work.workspaceVersion} work={work} />
    <div className={styles.workspaceGrid}><StrategyPanel work={work} />
      <ResultsPanel key={work.workspaceVersion} work={work} fixture={fixture} /></div>
  </Shell>;
}
