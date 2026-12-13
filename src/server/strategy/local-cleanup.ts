import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PrivateStore } from "@/server/platform/store";
import { publicationWorkspacePrefix, sweepPublicationWorkspaces } from "@/server/platform/workspace-publication";
import { busy, pruneStrategyState, readStrategyState } from "./workspace";

// The baseline T09 SQLite adapter wraps values to carry its storage expiry.
const envelopeSchema = z.strictObject({ expiresAt: z.int().positive(), value: z.unknown() });
const publicationShape = z.looseObject({
  expiresAt: z.int().positive(),
  closed: z.literal(true).optional(),
  strategy: z.object({ version: z.uuid(), value: z.unknown() }).optional(),
});

export async function sweepLocalWorkspace(store: PrivateStore, key: string, now: () => number, signal?: AbortSignal) {
  const shared = key.startsWith(publicationWorkspacePrefix);
  let envelope: z.infer<typeof envelopeSchema> | undefined;
  const view: PrivateStore = {
    async read(key, signal) {
      const entry = await store.read(key, signal);
      envelope = entry ? envelopeSchema.safeParse(entry.value).data : undefined;
      return envelope && entry ? { ...entry, value: envelope.value } : entry;
    },
    write(key, value, condition, signal) {
      return store.write(key, envelope ? { ...envelope, value } : value, condition, signal);
    },
  };
  if (shared) {
    // The platform owns closure, the tombstone and retention of committed runs.
    await sweepPublicationWorkspaces(view, (async function* () { yield key; })(), signal, now);
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const entry = await view.read(key, signal);
    if (!entry) return;
    const publication = shared ? publicationShape.parse(entry.value) : undefined;
    const slot = publication?.strategy;
    if (publication && (publication.closed || !slot || publication.expiresAt <= now())) return;
    const state = readStrategyState(slot ? slot.value : entry.value);
    if (!pruneStrategyState(state, now())) return;
    // Without the original scope IDs a sweep can only use the physical CAS. Change
    // the strategy version along with its value and copy all platform-owned fields.
    const update = publication ? { ...publication, strategy: { version: randomUUID(), value: state } } : state;
    if ((await view.write(key, update, { onlyIfMatch: entry.version }, signal)).written) return;
  }
  throw busy();
}
