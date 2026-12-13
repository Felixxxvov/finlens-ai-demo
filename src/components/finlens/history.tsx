"use client";

import { useEffect, useState } from "react";
import type { FinancialSnapshot, SavedStrategy, StockUniverse } from "@/contracts/dto";
import { errorText, referenceClosed, type WorkspaceApi } from "@/client/finlens-api";
import { atExpiry, samePool, sameSnapshot, snapshotReady } from "@/client/strategy-draft";
import { EvidenceDrawer, type EvidenceSelection } from "./evidence-drawer";
import { dataLabel, time } from "./labels";
import { CountStrip, Facts, Notice, SnapshotFacts } from "./ui";
import styles from "./finlens.module.css";

export function History({ record, api, universe, disabled }: {
  record: SavedStrategy; api: WorkspaceApi; universe?: StockUniverse; disabled?: boolean;
}) {
  const [selection, setSelection] = useState<EvidenceSelection>();
  const [snapshot, setSnapshot] = useState<FinancialSnapshot>();
  const [error, setError] = useState("");
  const [closed, setClosed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const refs = record.summary.references;
  const pool = record.strategy.universe;
  useEffect(() => {
    if (!refs || closed || disabled) return;
    const controller = new AbortController();
    void api.snapshots({ universeId: pool.id, universeVersion: pool.version, snapshotId: refs.snapshot.id }, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        const found = data.snapshots.find((item) => sameSnapshot(item.ref, refs.snapshot) && samePool(item.universe, pool));
        if (!found || found.dataLabel !== record.summary.dataLabel || found.status === "unavailable" ||
            (found.readableUntil && Date.parse(found.readableUntil) <= Date.now())) {
          setClosed(true);
          setSnapshot(undefined);
          setSelection(undefined);
          setError("历史引用当前不可读取。");
          return;
        }
        setSnapshot(found);
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setSnapshot(undefined);
        setSelection(undefined);
        if (referenceClosed(error)) setClosed(true);
        setError(errorText(error));
      });
    return () => controller.abort();
  }, [api, attempt, closed, disabled, pool, record.summary.dataLabel, refs]);

  useEffect(() => {
    if (!snapshot?.readableUntil) return;
    return atExpiry(snapshot.readableUntil, () => {
      setSnapshot(undefined);
      setSelection(undefined);
      setClosed(true);
      setError("历史引用已失效。");
    });
  }, [snapshot]);

  return <>
    <CountStrip counts={record.summary.counts} />
    <Facts entries={[
      ["执行时间", time(record.summary.executedAt)], ["行情日", record.summary.quoteDate],
      ["样本版本", pool.version], ["数据类型", dataLabel[record.summary.dataLabel]],
    ]} />
    {!refs && <Notice>历史证据引用未获准留存。可以用当前可用快照重新执行。</Notice>}
    {refs && !snapshot && !error && !disabled && <p role="status">正在核查历史快照权限…</p>}
    {error && <Notice tone="warning">历史快照不可用。{error} 可以选择可用快照重新确认并执行。
      {!closed && !disabled && <button type="button" onClick={() => { setError(""); setAttempt((count) => count + 1); }}>重试历史快照</button>}</Notice>}
    {!disabled && snapshot && refs && <>
      <details className={styles.disclosure}><summary>历史快照 · {snapshot.ref.id}</summary><SnapshotFacts snapshot={snapshot} /></details>
      {!snapshotReady(snapshot) && <Notice tone="warning">历史快照不可用于重新执行。可选择其他可用快照。</Notice>}
      {universe ? <div className={styles.historyLinks}><strong>历史标的证据</strong>
        <div className={styles.actions}>{universe.members.map((stock) => <button type="button" key={stock.code} onClick={() =>
          setSelection({ runId: refs.runId, snapshot: refs.snapshot, code: stock.code, name: stock.name })}>{stock.name} · {stock.code}</button>)}</div>
      </div> : <p className={styles.muted}>历史样本成员当前不可读取。</p>}
    </>}
    {!disabled && selection && <EvidenceDrawer api={api} selected={selection} close={() => setSelection(undefined)}
      onUnavailable={(message) => {
        setSelection(undefined);
        setSnapshot(undefined);
        setClosed(true);
        setError(message);
      }} />}
  </>;
}
