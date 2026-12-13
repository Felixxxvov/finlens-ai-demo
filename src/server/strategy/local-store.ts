import "server-only";
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { PrivateStore, WriteCondition } from "@/server/platform/store";
import { publicationWorkspacePrefix } from "@/server/platform/workspace-publication";
import { publicationRunArtifactPrefix } from "@/server/screening/publication-run-store";
import { sweepLocalWorkspace } from "./local-cleanup";
import { legacyStrategyPrefix } from "./workspace";

const expiry = z.object({ expiresAt: z.int().positive() });
const cleanupInterval = 60_000;
type CleanupJob = { timer: NodeJS.Timeout; controller: AbortController; pending?: Promise<void> };
const processState = globalThis as typeof globalThis & { finlensLocalSqliteCleanup?: Map<string, CleanupJob> };
// A route reload can recreate this module while the server process keeps running.
const cleanupJobs = processState.finlensLocalSqliteCleanup ??= new Map();

function cleanupFailed() {
  console.warn(JSON.stringify({ event: "finlens.local_sqlite_cleanup", outcome: "error" }));
}

function isFencedKey(key: string) {
  return key.startsWith(publicationWorkspacePrefix) || key.startsWith(publicationRunArtifactPrefix);
}

// Loopback store. Review mode must supply its own T09-managed PrivateStore.
export class LocalStrategyStore implements PrivateStore {
  readonly #key: Buffer;
  private readonly path: string;
  constructor(secret: string, path = resolve(".local", "t05-workspaces.sqlite"), private readonly now = Date.now,
    private readonly sweepArtifacts?: (store: LocalStrategyStore, signal?: AbortSignal) => Promise<void>) {
    this.#key = createHmac("sha256", secret).update("t05-local-strategy-store-v1").digest();
    this.path = resolve(path);
    void this.startCleanup().catch(cleanupFailed);
  }

  startCleanup(): Promise<void> {
    const key = process.platform === "win32" ? this.path.toLowerCase() : this.path;
    const existing = cleanupJobs.get(key);
    if (existing) return existing.pending ?? Promise.resolve();
    const controller = new AbortController();
    const run = () => {
      job.pending ??= this.sweepExpired(controller.signal)
        .catch((error: unknown) => { if (error !== controller.signal.reason) throw error; })
        .finally(() => { job.pending = undefined; });
      return job.pending;
    };
    const timer = setInterval(() => { void run().catch(cleanupFailed); }, cleanupInterval);
    timer.unref();
    const job: CleanupJob = { timer, controller };
    cleanupJobs.set(key, job);
    return run();
  }

  async stopCleanup(): Promise<void> {
    const key = process.platform === "win32" ? this.path.toLowerCase() : this.path;
    const job = cleanupJobs.get(key);
    if (!job) return;
    clearInterval(job.timer);
    job.controller.abort();
    cleanupJobs.delete(key);
    await job.pending;
  }

  async sweepExpired(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const keys = this.withDb((db) => {
      db.prepare("DELETE FROM workspace_entry WHERE expires <= ? AND key NOT LIKE ? AND key NOT LIKE ?")
        .run(this.now(), publicationWorkspacePrefix + "%", publicationRunArtifactPrefix + "%");
      return db.prepare("SELECT key FROM workspace_entry WHERE key LIKE ? OR key LIKE ?")
        .all(publicationWorkspacePrefix + "%", legacyStrategyPrefix + "%");
    });
    let failures = 0;
    for (const { key } of keys) {
      signal?.throwIfAborted();
      try {
        await sweepLocalWorkspace(this, String(key), this.now, signal);
      } catch {
        signal?.throwIfAborted();
        failures++;
      }
    }
    await this.sweepArtifacts?.(this, signal);
    if (failures) throw new Error("One or more local workspaces could not be cleaned");
  }

  async *keys(prefix: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const rows = this.withDb((db) =>
      db.prepare("SELECT key FROM workspace_entry WHERE substr(key, 1, ?) = ?").all(prefix.length, prefix));
    for (const { key } of rows) {
      signal?.throwIfAborted();
      yield String(key);
    }
  }

  async eraseRunArtifact(key: string, version: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!key.startsWith(publicationRunArtifactPrefix)) throw new Error("Expected a publication run artifact");
    return this.withDb((db) =>
      db.prepare("DELETE FROM workspace_entry WHERE key = ? AND version = ?").run(key, version).changes === 1);
  }

  private withDb<T>(action: (db: DatabaseSync) => T): T {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.path);
    try {
      db.exec(`PRAGMA busy_timeout = 250;
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS workspace_entry (
          key TEXT PRIMARY KEY, version TEXT NOT NULL, expires INTEGER NOT NULL, value TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS workspace_expiry ON workspace_entry(expires);`);
      return action(db);
    } finally {
      db.close();
    }
  }

  private seal(key: string, value: unknown) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(key));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
  }

  async read(key: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return this.withDb((db) => {
      const shared = Number(isFencedKey(key));
      const row = db.prepare("SELECT version, value FROM workspace_entry WHERE key = ? AND (expires > ? OR ?)")
        .get(key, this.now(), shared);
      if (!row) return null;
      const bytes = Buffer.from(String(row.value), "base64");
      const cipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(key));
      cipher.setAuthTag(bytes.subarray(12, 28));
      let clear: string;
      try {
        clear = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
      } catch {
        // An ephemeral local signing key can change after restarting Next.
        // Only the platform can close a shared record that may contain run history.
        if (shared) throw new Error("Unable to decrypt the local publication record");
        db.prepare("DELETE FROM workspace_entry WHERE key = ? AND version = ?").run(key, String(row.version));
        return null;
      }
      return { value: JSON.parse(clear) as unknown, version: String(row.version) };
    });
  }

  async write(key: string, value: unknown, condition: WriteCondition, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const version = randomUUID();
    const boundary = expiry.safeParse(value);
    const shared = Number(isFencedKey(key));
    // Workspaces and artifacts have separate deadlines governed by publication CAS.
    const expires = shared ? Number.MAX_SAFE_INTEGER : boundary.success ? boundary.data.expiresAt : this.now() + cleanupInterval;
    const sealed = this.seal(key, value);
    return this.withDb((db) => {
      signal?.throwIfAborted();
      const now = this.now();
      if (expires <= now) return { written: false as const };
      const changes = "onlyIfNew" in condition
        ? db.prepare(`INSERT INTO workspace_entry VALUES (?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET version = excluded.version, expires = excluded.expires, value = excluded.value
            WHERE workspace_entry.expires <= ? AND ? = 0`).run(key, version, expires, sealed, now, shared).changes
        : db.prepare(`UPDATE workspace_entry SET version = ?, expires = ?, value = ?
            WHERE key = ? AND version = ? AND (expires > ? OR ?)`)
          .run(version, expires, sealed, key, condition.onlyIfMatch, now, shared).changes;
      return changes ? { written: true as const, version } : { written: false as const };
    });
  }
}
