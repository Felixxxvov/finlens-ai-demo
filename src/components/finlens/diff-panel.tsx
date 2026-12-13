import { useState } from "react";
import type { Code, DiffRow, Id, StrategyDiff } from "@/contracts/dto";
import { displayValue, metricShort, operator, reason, stockVerdict, verdict } from "./labels";
import { CountStrip, Notice, Tag } from "./ui";
import styles from "./finlens.module.css";

const groups: { id: string; label: string; match: (row: DiffRow) => boolean }[] = [
  { id: "all", label: "全池", match: () => true },
  { id: "entered", label: "新增入选", match: (row) => row.before !== "included" && row.after === "included" },
  { id: "removed", label: "移出入选", match: (row) => row.before === "included" && row.after !== "included" },
  { id: "unknown-in", label: "进入待验证", match: (row) => row.before !== "pending" && row.after === "pending" },
  { id: "unknown-out", label: "离开待验证", match: (row) => row.before === "pending" && row.after !== "pending" },
  { id: "blocked", label: "仍未入选", match: (row) => row.before !== "included" && row.after !== "included" },
];

export function DiffPanel({ diff, open, valueRestricted }: {
  diff: StrategyDiff; open: (index: number) => void; valueRestricted: (code: Code, id: Id) => boolean;
}) {
  const [filter, setFilter] = useState("all");
  const condition = diff.after.strategy.conditions.find((row) => row.id === diff.changedConditionId);
  const moved = diff.rows.some((row) => row.before !== row.after);
  const crossed = diff.rows.filter((row) => row.beforeCondition.verdict !== row.afterCondition.verdict).length;
  const view = groups.find((group) => group.id === filter) ?? groups[0];
  const rows = diff.rows.filter(view.match);
  return <section className={styles.diff} aria-labelledby="diff-heading">
    <div className={styles.diffHead}>
      <h3 id="diff-heading">在同一快照比较</h3>
      <span className={styles.context} title={diff.snapshot.hash}>{diff.snapshot.id}</span>
    </div>
    <p className={styles.diffRule}>{condition && <>{metricShort[condition.metricId]} <strong>
      {operator[condition.op]} {displayValue(diff.beforeThreshold, condition.unit)} <span className={styles.arrow}>→</span> {operator[condition.op]} {displayValue(diff.afterThreshold, condition.unit)}
    </strong></>}</p>
    <p className={styles.basis}>基准运行 {diff.baseRunId} · 改后运行 {diff.after.runId}</p>
    <CountStrip before={diff.beforeCounts} counts={diff.after.counts} />
    {!moved && <Notice>本次没有标的改变总体状态。{crossed ? crossed + " 只标的的此条件判定发生变化，详见逐股原因。" : "全池的变更条件判定均保持原判定。"}</Notice>}
    <div className={styles.filters} aria-label="差分分组">
      {groups.map((group) => <button key={group.id} type="button" aria-pressed={filter === group.id} onClick={() => setFilter(group.id)}>
        {group.label} <span>{diff.rows.filter(group.match).length}</span>
      </button>)}
    </div>
    {!rows.length && <p className={styles.emptySmall}>该分组没有标的。</p>}
    <ul className={styles.diffRows}>{rows.map((row) => {
      const index = diff.after.stocks.findIndex((item) => item.stock.code === row.code);
      const stock = diff.after.stocks[index];
      const blockers = [...(row.afterCondition.verdict !== "pass" ? [row.afterCondition] : []), ...row.remainingBlockers];
      return <li key={row.code}>
        <div className={styles.split}>
          <div><strong>{stock?.stock.name ?? row.code}</strong> <code>{row.code}</code></div>
          {stock && <button type="button" onClick={() => open(index)}>查看改后证据</button>}
        </div>
        <div className={styles.inline}><Tag state={row.before} /><span className={styles.arrow}>→</span><Tag state={row.after} /></div>
        <p>触发条件 · {metricShort[row.afterCondition.metricId]}，实际值 {valueRestricted(row.code, row.afterCondition.evidenceId)
          ? "受限" : displayValue(row.afterCondition.display, row.afterCondition.unit)}。
          {" "}{verdict[row.beforeCondition.verdict]} → {verdict[row.afterCondition.verdict]}
          {row.before !== row.after && " · " + stockVerdict[row.before] + "变为" + stockVerdict[row.after]}</p>
        {!blockers.length && row.after === "included" && <p className={styles.muted}>改后全部条件通过。</p>}
        {!!blockers.length && <div className={styles.blockers}><strong>改后阻断原因</strong>
          <ul>{blockers.map((blocker) => <li key={blocker.conditionId}>
            {metricShort[blocker.metricId]} · {verdict[blocker.verdict]} · {blocker.reasons.map((item) => reason[item]).join("、")}
          </li>)}</ul></div>}
      </li>;
    })}</ul>
  </section>;
}
