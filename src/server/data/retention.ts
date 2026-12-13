import "server-only";
import type { PrivateStore, WriteCondition, WriteResult } from "@/server/platform/store";
import { fail } from "@/server/platform/errors";

export interface DataStore extends PrivateStore {
  // A production adapter must guarantee deletion (including derived copies) within the licensed retention window.
  writeWithRetention?(
    key: string, value: unknown, condition: WriteCondition, retainUntil: number, signal?: AbortSignal,
  ): Promise<WriteResult>;
}

export function writeRetained(
  store: DataStore, key: string, value: unknown, retainUntil: number, fixture: boolean, signal?: AbortSignal,
) {
  if (fixture) return store.write(key, value, { onlyIfNew: true }, signal);
  if (!store.writeWithRetention) throw fail("DATA_UNAVAILABLE", "私有存储尚未接入授权期限销毁能力");
  return store.writeWithRetention(key, value, { onlyIfNew: true }, retainUntil, signal);
}
