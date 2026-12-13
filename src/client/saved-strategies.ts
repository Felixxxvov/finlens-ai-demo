import { SavedStrategySchema, type SavedStrategy, type ScreeningResult } from "@/contracts/dto";
import { FinLensError } from "./finlens-api";
import { sameSnapshot } from "./strategy-draft";

const storageKey = "finlens.saved-strategies.v1";
const demoKey = storageKey + ".demo";
export type DemoSaveScope = { id: string; expiresAt: number };

function savedKey(fixture: boolean, demo?: DemoSaveScope) {
  return demo ? demoKey : storageKey + (fixture ? ".fixture" : "");
}

export function clearDemoSaved(demo?: DemoSaveScope) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(demoKey) ?? "null");
    if (!demo || stored?.id === demo.id) sessionStorage.removeItem(demoKey);
  } catch {
    // Access remains blocked by the signed session even when browser storage is disabled.
  }
}

function storageFailure(error: unknown, writing: boolean) {
  if (error instanceof DOMException && error.name === "SecurityError") {
    return new FinLensError("浏览器已禁用本地存储。");
  }
  if (writing && error instanceof DOMException && error.name === "QuotaExceededError") {
    return new FinLensError("本地存储空间不足。");
  }
  return new FinLensError(writing ? "无法写入本地存储，请重试。" : "无法读取本地存储，请重试。");
}

export function readSaved(fixture: boolean, demo?: DemoSaveScope): SavedStrategy[] {
  let records: string | null;
  try {
    records = (demo ? sessionStorage : localStorage).getItem(savedKey(fixture, demo));
  } catch (error) {
    throw storageFailure(error, false);
  }
  if (records === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(records);
    if (demo) {
      const stored = raw as (DemoSaveScope & { records?: unknown }) | null;
      if (stored?.id !== demo.id || stored.expiresAt !== demo.expiresAt || Date.now() >= demo.expiresAt) {
        sessionStorage.removeItem(demoKey);
        return [];
      }
      raw = stored.records;
    }
  } catch {
    throw new FinLensError("策略记录已损坏或版本不受支持。");
  }
  const data = SavedStrategySchema.array().safeParse(raw);
  if (!data.success || data.data.some((item) => (item.summary.dataLabel === "fixture") !== fixture)) {
    throw new FinLensError("策略记录已损坏或版本不受支持。");
  }
  return data.data;
}

export async function saveExecuted(name: string, run: ScreeningResult, fixture: boolean, signal: AbortSignal,
                                   demo?: DemoSaveScope): Promise<SavedStrategy> {
  if (!run.saveProjection) throw new FinLensError("本次运行的保存权限不可用。");
  const strategy = SavedStrategySchema.parse({
    storageVersion: 1, id: crypto.randomUUID(), name: name.trim(), savedAt: new Date().toISOString(),
    strategy: run.strategy, summary: run.saveProjection,
  });
  const { summary } = strategy;
  if ((summary.dataLabel === "fixture") !== fixture || summary.dataLabel !== run.dataLabel ||
    summary.executedAt !== run.executedAt || (summary.references && (
      summary.references.runId !== run.runId || !sameSnapshot(summary.references.snapshot, run.snapshot)))) {
    throw new FinLensError("运行与保存投影不一致。");
  }
  const key = savedKey(fixture, demo);
  if (typeof navigator.locks?.request !== "function") {
    throw new FinLensError("当前浏览器不支持 Web Locks，无法安全保存策略。");
  }
  try {
    await navigator.locks.request(key, { signal }, () => {
      signal.throwIfAborted();
      if (demo && Date.now() >= demo.expiresAt) throw new FinLensError("演示会话已结束。");
      const records = [strategy, ...readSaved(fixture, demo)];
      try {
        if (demo) sessionStorage.setItem(key, JSON.stringify({ ...demo, records }));
        else localStorage.setItem(key, JSON.stringify(records));
      } catch (error) {
        throw storageFailure(error, true);
      }
    });
  } catch (error) {
    if (error instanceof FinLensError || signal.aborted) throw error;
    throw new FinLensError("无法取得策略保存锁，请重试。");
  }
  return strategy;
}
