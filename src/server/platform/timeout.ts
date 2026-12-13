import "server-only";
import { fail } from "./errors";

export const budgets = {
  read: 3000, validate: 3000, intent: 12000, screen: 5000, diff: 8000, refresh: 30000,
} as const;

export async function withDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parent?: AbortSignal,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("Invalid request deadline");
  const controller = new AbortController();
  const onAbort = () => controller.abort(fail("TIMEOUT", "请求已取消", true));
  parent?.addEventListener("abort", onAbort, { once: true });
  if (parent?.aborted) onAbort();

  let stopWaiting: () => void = () => undefined;
  const waiting = new Promise<never>((_, reject) => {
    stopWaiting = () => reject(controller.signal.reason);
    controller.signal.addEventListener("abort", stopWaiting, { once: true });
    if (controller.signal.aborted) stopWaiting();
  });
  const timer = setTimeout(() => controller.abort(fail("TIMEOUT", "请求已超时", true)), timeoutMs);

  try {
    const task = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    });
    return await Promise.race([task, waiting]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onAbort);
    controller.signal.removeEventListener("abort", stopWaiting);
  }
}
