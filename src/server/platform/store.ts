import "server-only";

export type StoreEntry = { value: unknown; version: string };
export type WriteCondition = { onlyIfNew: true } | { onlyIfMatch: string };
export type WriteResult = { written: false } | { written: true; version: string };

// Reads are strong. Conditional writes are atomic for one key only. Use a CAS tombstone before physical cleanup.
export interface PrivateStore {
  read(key: string, signal?: AbortSignal): Promise<StoreEntry | null>;
  write(key: string, value: unknown, condition: WriteCondition, signal?: AbortSignal): Promise<WriteResult>;
}

// Single-process test adapter. It is never selected for review mode.
export class MemoryPrivateStore implements PrivateStore {
  readonly #entries = new Map<string, StoreEntry>();
  #sequence = 0;

  async read(key: string, signal?: AbortSignal): Promise<StoreEntry | null> {
    signal?.throwIfAborted();
    return structuredClone(this.#entries.get(key) ?? null);
  }

  async write(key: string, value: unknown, condition: WriteCondition, signal?: AbortSignal): Promise<WriteResult> {
    signal?.throwIfAborted();
    const current = this.#entries.get(key);
    if ("onlyIfNew" in condition ? current !== undefined : current?.version !== condition.onlyIfMatch) {
      return { written: false };
    }
    const version = String(++this.#sequence);
    this.#entries.set(key, { value: structuredClone(value), version });
    return { written: true, version };
  }

}
