import "server-only";
import { randomUUID } from "node:crypto";
import { getDeployStore, type Store } from "@netlify/blobs";
import { z } from "zod";
import type { PrivateStore, WriteCondition, WriteResult } from "./store";

const envelope = z.strictObject({ revision: z.uuid(), value: z.json() });
type Blobs = Pick<Store, "getWithMetadata" | "setJSON" | "list">;

export class BlobsPrivateStore implements PrivateStore {
  constructor(private readonly open: (signal?: AbortSignal) => Blobs) {}

  async read(key: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const entry = await this.open(signal).getWithMetadata(key, { consistency: "strong", type: "json" });
    signal?.throwIfAborted();
    if (!entry) return null;
    if (!entry.etag) throw new Error("Private object version unavailable");
    return { value: envelope.parse(entry.data).value, version: entry.etag };
  }

  async write(key: string, value: unknown, condition: WriteCondition, signal?: AbortSignal): Promise<WriteResult> {
    signal?.throwIfAborted();
    // A distinct body per CAS prevents version reuse when the logical value changes back.
    const wrapped = envelope.parse({ revision: randomUUID(), value: JSON.parse(JSON.stringify(value)) });
    const result = await this.open(signal).setJSON(key, wrapped, condition);
    signal?.throwIfAborted();
    if (!result.modified) return { written: false };
    if (!result.etag) throw new Error("Private write outcome requires reconciliation");
    return { written: true, version: result.etag };
  }

  async *keys(prefix: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    for await (const page of this.open(signal).list({ prefix, paginate: true })) {
      for (const { key } of page.blobs) {
        signal?.throwIfAborted();
        if (key.startsWith(prefix)) yield key;
      }
    }
  }
}

export function openReviewBlobs(name: string) {
  return new BlobsPrivateStore((signal) => getDeployStore({
    name, consistency: "strong",
    fetch: (input, init) => fetch(input, { ...init, signal: signal ?? init?.signal, cache: "no-store" }),
  }));
}
