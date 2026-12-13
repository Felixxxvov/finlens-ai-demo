import type { Workbench } from "@/client/use-workbench";
import { snapshotReady, thresholdFromText, unlinkCondition } from "@/client/strategy-draft";
import type { MetricDefinition, Operator, StrategyCondition } from "@/contracts/dto";
import { basis, dataLabel, issueLabel, metricShort, operator, units } from "./labels";
import { Facts, Notice, SnapshotFacts, Source } from "./ui";
import styles from "./finlens.module.css";

export function StrategyPanel({ work }: { work: Workbench }) {
  const { draft, catalogData, universe } = work;
  const metrics = catalogData?.metrics.filter((item) => item.enabled) ?? [];
  const rows = draft?.strategy.conditions ?? [];
  const decisions = draft?.strategy.intent?.decisions ?? [];
  const fragments = draft?.intent?.fragments ?? [];
  const unresolved = fragments.filter((fragment) => !decisions.some((decision) => decision.fragmentId === fragment.id && decision.action === "map"));
  function rowUpdate(id: string, change: Partial<StrategyCondition>, thresholdText?: string) {
    const next = rows.map((row) => row.id === id ? { ...row, ...change } : row);
    work.edit(next, thresholdText !== undefined ? { ...draft?.thresholds, [id]: thresholdText } : undefined);
  }

  function add(metric: MetricDefinition) {
    work.edit([...rows, {
      id: crypto.randomUUID(), metricId: metric.id, op: metric.operators[0] ?? null, threshold: null, unit: metric.unit,
    }]);
  }

  function mapFragment(id: string, fragmentId: string) {
    const next: StrategyCondition[] = rows.map((row) => {
      if (row.id !== id) return row;
      const condition = unlinkCondition(row);
      return fragmentId ? { ...condition, fragmentId } : condition;
    });
    work.edit(next, undefined, fragments.flatMap((fragment) => {
      const ids = next.filter((row) => row.fragmentId === fragment.id).map((row) => row.id);
      if (ids.length) return [{ fragmentId: fragment.id, action: "map" as const, conditionIds: ids }];
      return decisions.filter((item) => item.fragmentId === fragment.id && item.action === "discard");
    }));
  }

  function discard(fragmentId: string) {
    const next = rows.map((row) => {
      if (row.fragmentId !== fragmentId) return row;
      return unlinkCondition(row);
    });
    work.edit(next, undefined, [
      ...decisions.filter((item) => item.fragmentId !== fragmentId), { fragmentId, action: "discard", conditionIds: [] },
    ]);
  }

  return <div className={styles.stack}>
    <section className={styles.panel} aria-labelledby="rules-title">
      <div className={styles.panelHead}>
        <div><h2 id="rules-title">筛选条件</h2><p>AND · 所有条件通过才入选。</p></div>
        <button type="button" aria-disabled={!work.canConfirm} aria-live="polite" data-confirmed={work.confirmed}
          onClick={() => void work.confirm()}>
          {work.confirmation.status === "loading" ? "确认中…" : work.confirmed ? "策略已确认" : "确认策略"}
        </button>
      </div>
      <div className={styles.panelBody}>
        {draft && <div className={styles.muted}>{draft.source === "proposal" ? "AI 提议" : draft.source === "saved" ? "已保存规则" : "手动策略"}
          {" · "}{rows.length} 条条件</div>}
        {draft?.intent && draft.intent.originalText !== work.text && <blockquote>{draft.intent.originalText}</blockquote>}
        {unresolved.length > 0 && <ul className={styles.fragmentList}>
          {unresolved.map((fragment) => {
            const decision = decisions.find((item) => item.fragmentId === fragment.id);
            return <li key={fragment.id}><div><strong>「{fragment.text}」</strong> <span>
              {decision?.action === "discard" ? "已舍弃" :
                issueLabel[fragment.issueCode ?? "UNMAPPED"] ?? "待处理"}</span></div>
              {!decision && <button type="button" disabled={work.busy} onClick={() => discard(fragment.id)}>舍弃此意图</button>}
            </li>;
          })}
        </ul>}
        {!rows.length && <p className={styles.emptySmall}>添加筛选条件，或从自然语言意图生成提议。</p>}
        {rows.map((row, index) => {
          const metric = metrics.find((item) => item.id === row.metricId);
          const rowId = "rule-" + row.id;
          const errors = work.issues.filter((issue) => issue.conditionIds?.includes(row.id));
          const currentFragment = fragments.find((fragment) => fragment.id === row.fragmentId);
          return <fieldset className={styles.rule} key={row.id} disabled={work.busy} data-invalid={!!errors.length}>
            <legend>条件 {index + 1}</legend>
            <div className={styles.ruleTop}>
              <label htmlFor={rowId}>指标
                <select id={rowId} value={row.metricId} aria-invalid={!!errors.length} aria-describedby={errors.length ? rowId + "-error" : undefined}
                  onChange={(event) => {
                    const next = metrics.find((item) => item.id === event.target.value);
                    if (next) rowUpdate(row.id, {
                      metricId: next.id, unit: next.unit, threshold: next.unit === row.unit ? row.threshold : null,
                      op: row.op && next.operators.includes(row.op) ? row.op : next.operators[0] ?? null,
                    }, next.unit === row.unit ? undefined : "");
                  }}>
                  {!metric && <option value={row.metricId}>{metricShort[row.metricId]}（当前不可用）</option>}
                  {metrics.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
              <button type="button" className={styles.iconButton} aria-label={"删除条件 " + (index + 1)}
                onClick={() => work.edit(rows.filter((item) => item.id !== row.id))}>×</button>
            </div>
            <div className={styles.ruleValues}>
              <label>比较符<select aria-label={"条件 " + (index + 1) + " 比较符"} value={row.op ?? ""} onChange={(event) =>
                rowUpdate(row.id, { op: (event.target.value || null) as Operator | null })}>
                <option value="">请选择</option>
                {(metric?.operators ?? Object.keys(operator) as Operator[]).map((op) => <option key={op} value={op}>{operator[op]}</option>)}
              </select></label>
              <label>阈值<input aria-label={"条件 " + (index + 1) + " 阈值"} inputMode="decimal" maxLength={100}
                placeholder="填写数字" value={draft?.thresholds[row.id] ?? ""} aria-invalid={!!errors.length}
                aria-describedby={errors.length ? rowId + "-error" : undefined}
                onChange={(event) => rowUpdate(row.id, { threshold: thresholdFromText(event.target.value) }, event.target.value)} /></label>
              <span className={styles.unit}>{units[row.unit].trim()}</span>
            </div>
            {metric && <p className={styles.basis}>{basis[metric.basisId] ?? metric.basisId}</p>}
            {fragments.length > 0 && <label className={styles.mapping}>关联原词<select
              aria-label={"条件 " + (index + 1) + " 关联原词"} value={row.fragmentId ?? ""} title={currentFragment?.text}
              onChange={(event) => mapFragment(row.id, event.target.value)}>
              <option value="">无关联</option>
              {fragments.map((fragment) => <option key={fragment.id} value={fragment.id}>{fragment.text}</option>)}
            </select></label>}
            {!!errors.length && <p className={styles.fieldError} id={rowId + "-error"}>{errors.map((issue) => issue.message).join(" ")}</p>}
          </fieldset>;
        })}
        <button type="button" className={styles.addRule} disabled={work.busy || !draft || !metrics.length || rows.length >= 20}
          onClick={() => metrics[0] && add(metrics[0])}>＋ 添加条件</button>
        {!!work.issues.length && rows.length > 0 && <Notice tone="warning">
          <strong>请检查条件</strong>
          <ul className={styles.issueList}>{work.issues.map((issue, index) => <li key={issue.code + index}>
            {issue.message} {issue.conditionIds?.map((id) => {
              const index = rows.findIndex((row) => row.id === id);
              return index >= 0 && <a key={id} href={"#rule-" + id} onClick={() => document.getElementById("rule-" + id)?.focus()}>
                条件 {index + 1}</a>;
            })}
          </li>)}</ul>
        </Notice>}
        {work.validation.status === "error" && <Notice tone="error">{work.validation.message} <button onClick={work.retryValidation}>重试校验</button></Notice>}
        {work.confirmation.status === "error" && <Notice tone="error">{work.confirmation.message}
          {!!work.issues.length && <button onClick={work.retryValidation}>重新校验</button>}
        </Notice>}
        {draft && catalogData && !work.ruleVersionReady && <Notice tone="warning">
          此草稿的样本或指标版本不可执行，请核对下方样本。
          {universe && draft.strategy.metricVersion !== catalogData.metricVersion &&
            <button disabled={work.busy} onClick={work.useCurrentMetricVersion}>按当前指标版本继续</button>}
        </Notice>}
        {rows.length > 0 && !work.issues.length && (work.validation.status === "loading" || work.validation.status === "idle") &&
          <p role="status">正在校验规则…</p>}
      </div>
    </section>
    <section className={styles.panel} aria-labelledby="snapshot-title">
      <div className={styles.panelHead}><div><h2 id="snapshot-title">样本与快照</h2><p>执行时固定样本范围和数据时点。</p></div></div>
      <div className={styles.panelBody}>
        {catalogData && catalogData.universes.length > 0 && <label>样本范围<select
          disabled={work.busy} value={universe ? universe.ref.id + "/" + universe.ref.version : ""} onChange={(event) => {
            const pool = catalogData.universes.find(({ ref }) => ref.id + "/" + ref.version === event.target.value);
            if (pool) work.selectPool(pool.ref);
          }}>
          <option value="" disabled>请选择可用样本</option>
          {catalogData.universes.map((item) => <option key={item.ref.id + item.ref.version} value={item.ref.id + "/" + item.ref.version}>{item.label}</option>)}
        </select></label>}
        {universe && <Facts entries={[
          ["样本版本", universe.ref.version], ["选样日 / 样本", universe.selectionDate + " / " + universe.members.length + " 只"],
          ["名单出处", <Source source={universe.source} key="pool" />],
        ]} />}
        {work.snapshots.status === "loading" && <p role="status">正在读取快照…</p>}
        {work.snapshots.status === "error" && <Notice tone="error">快照读取失败。{work.snapshots.message} <button onClick={work.retrySnapshots}>重试快照</button></Notice>}
        {work.snapshots.status === "ok" && (work.snapshots.data.snapshots.length ? <label>数据快照
          <select value={work.snapshotId} disabled={work.busy} onChange={(event) => work.selectSnapshot(event.target.value)}>
            <option value="">请选择快照</option>
            {work.snapshots.data.snapshots.map((item) => {
              const available = snapshotReady(item) && !work.blockedSnapshots.includes(item.ref.id + ":" + item.ref.hash);
              return <option key={item.ref.id} value={item.ref.id} disabled={!available}>
                {item.quoteDate} · {dataLabel[item.dataLabel]} · {available ? "可用" : "不可用"}（{item.ref.id}）
              </option>;
            })}
          </select></label> : <Notice tone="warning">当前没有可执行的金融数据快照。</Notice>)}
        {work.snapshot && <SnapshotFacts snapshot={work.snapshot} />}
        {!work.ready && work.snapshots.status === "ok" && work.snapshots.data.snapshots.length > 0 && <p className={styles.muted}>
          {work.snapshot ? "当前快照不可执行，请选择匹配且可用的快照。" : "执行前请选择可用快照。"}
        </p>}
        {!work.ready && work.runRetry && work.snapshots.status === "ok" &&
          <button type="button" onClick={work.retrySnapshots}>重试快照</button>}
      </div>
    </section>
  </div>;
}
