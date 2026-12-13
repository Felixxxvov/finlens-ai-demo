import "server-only";
import { z } from "zod";
import { FinancialSnapshotSchema, IdSchema, SnapshotRefSchema, type FinancialSnapshot, type PoolRef, type SnapshotRef } from "@/contracts/dto";
import { requireAccess, type AccessPolicy, type AccessSubject } from "@/server/platform/access";
import { ApiFailure, fail } from "@/server/platform/errors";
import { writeRetained, type DataStore } from "./retention";
import { samePool, sameSnapshot, supportsSnapshot, verifySnapshot, type Snapshot } from "./snapshot";

export type SnapshotDescriptor = { ref: Snapshot["ref"]; manifest: Snapshot["body"]["manifest"]; licenseId: string };
export type SnapshotGrant = {
  readableUntil: number;
  freshness: { kind: "current"; latestClosedDate: string } | { kind: "historical" };
  historicalReplay: boolean;
  evidence: "values" | "source_only" | "restricted";
  evidenceInputs: boolean;
  runRetentionUntil?: number;
  // Only irrevocable browser-lifetime grants may enable this projection.
  saving: FinancialSnapshot["saving"];
};

export interface DataAccess extends AccessPolicy {
  readGrant(subject: AccessSubject, descriptor: SnapshotDescriptor, signal?: AbortSignal): Promise<SnapshotGrant | null>;
  retentionGrant(subject: AccessSubject, descriptor: Omit<SnapshotDescriptor, "licenseId">, signal?: AbortSignal):
    Promise<{ licenseId: string; retainUntil: number } | null>;
}

const entry = z.strictObject({ snapshot: z.unknown(), licenseId: IdSchema, retainUntil: z.int().positive() });
const index = SnapshotRefSchema.array();
type Entry = { snapshot: Snapshot; licenseId: string; retainUntil: number };

function indexKey(pool: PoolRef) {
  return `snapshots-v1/index/${pool.id}/${pool.version}`;
}

function snapshotKey(id: string) {
  return `snapshots-v1/content/${id}`;
}

export class SnapshotRepository {
  constructor(private readonly store: DataStore, private readonly access: DataAccess, private readonly now = Date.now) {}

  async publish(subject: AccessSubject, input: Snapshot, signal?: AbortSignal) {
    const snapshot = verifySnapshot(input);
    const { manifest } = snapshot.body;
    await requireAccess(this.access, subject, { kind: "publish_snapshot", universe: manifest.universe }, signal);
    if (manifest.dataLabel === "development_real" ||
        (subject.scope === "review" && manifest.dataLabel === "fixture") ||
        (subject.scope === "demo" && manifest.dataLabel !== "fixture")) {
      throw fail("ACCESS_DENIED", "此数据标签只允许相应的本地验证");
    }
    if (!supportsSnapshot(snapshot)) throw fail("STALE_CONTEXT", "快照版本不可发布");
    const permission = await this.access.retentionGrant(subject, { ref: snapshot.ref, manifest }, signal);
    if (!permission || !Number.isSafeInteger(permission.retainUntil) || permission.retainUntil <= this.now()) {
      throw fail("ACCESS_DENIED", "缺少有效的快照留存许可");
    }
    const saved = entry.parse({ snapshot, ...permission });
    const key = snapshotKey(snapshot.ref.id);
    const write = await writeRetained(this.store, key, saved, permission.retainUntil, manifest.dataLabel === "fixture", signal);
    if (!write.written) {
      const existing = await this.store.read(key, signal);
      const previous = existing && entry.safeParse(existing.value);
      if (!previous || !previous.success || previous.data.licenseId !== permission.licenseId ||
        previous.data.retainUntil !== permission.retainUntil) {
        throw fail("ACCESS_DENIED", "快照留存许可发生变化");
      }
      verifySnapshot(previous.data.snapshot, snapshot.ref);
    }
    const manifestKey = indexKey(manifest.universe);
    for (let attempt = 0; attempt < 4; attempt++) {
      if (permission.retainUntil <= this.now()) throw fail("ACCESS_DENIED", "快照留存许可已结束");
      const current = await this.store.read(manifestKey, signal);
      const refs = index.parse(current?.value ?? []);
      if (refs.some((ref) => sameSnapshot(ref, snapshot.ref))) return snapshot.ref;
      const update = await this.store.write(manifestKey, [...refs, snapshot.ref],
        current ? { onlyIfMatch: current.version } : { onlyIfNew: true }, signal);
      if (update.written) return snapshot.ref;
    }
    throw fail("BUSY", "快照发布目录正忙", true);
  }

  async #open(subject: AccessSubject, pool: PoolRef, ref: SnapshotRef, signal?: AbortSignal) {
    if (!(await this.access.can(subject, { kind: "read_snapshot", universe: pool, snapshot: ref }, signal))) return null;
    const record = await this.store.read(snapshotKey(ref.id), signal);
    if (!record) return null;
    const saved = entry.parse(record.value);
    const snapshot = verifySnapshot(saved.snapshot, ref);
    const { manifest } = snapshot.body;
    if (!samePool(pool, manifest.universe) || manifest.dataLabel === "development_real" ||
      (subject.scope === "review" && manifest.dataLabel === "fixture") ||
      (subject.scope === "demo" && manifest.dataLabel !== "fixture")) return null;
    const grant = await this.access.readGrant(subject, { ref, manifest, licenseId: saved.licenseId }, signal);
    if (!grant) return null;
    return this.#project({ ...saved, snapshot }, grant);
  }

  #project(record: Entry, grant: SnapshotGrant) {
    const { snapshot } = record;
    const { manifest } = snapshot.body;
    const until = Math.min(record.retainUntil, grant.readableUntil);
    if (!Number.isSafeInteger(until) || until <= this.now()) throw fail("REFERENCE_EXPIRED", "快照读取许可已结束");
    const supported = supportsSnapshot(snapshot);
    const historical = grant.freshness.kind === "historical";
    const current = grant.freshness.kind === "current" && manifest.quoteDate === grant.freshness.latestClosedDate;
    const stale = grant.freshness.kind === "current" && manifest.quoteDate < grant.freshness.latestClosedDate;
    const ready = supported && (current || historical);
    const metadata = FinancialSnapshotSchema.parse({
      ...manifest, ref: snapshot.ref, readableUntil: new Date(until).toISOString(),
      saving: grant.saving, reproducible: supported && (ready || (stale && grant.historicalReplay)),
      status: ready ? "ready" : supported && stale ? "stale" : "unavailable",
      freshness: historical ? "historical_as_of" : current ? "current_eod" : stale ? "stale" : "unknown",
      reason: ready ? undefined : !supported ? "SNAPSHOT_NOT_REPRODUCIBLE" : stale ? "STALE" : "TIME_UNVERIFIED",
    });
    return { snapshot, metadata, grant, readableUntil: until, retainUntil: record.retainUntil };
  }

  async list(subject: AccessSubject, pool: PoolRef, id?: string, signal?: AbortSignal) {
    const current = await this.store.read(indexKey(pool), signal);
    const refs = index.parse(current?.value ?? []).filter((ref) => !id || ref.id === id);
    const snapshots: FinancialSnapshot[] = [];
    for (const ref of refs) {
      try {
        const version = await this.#open(subject, pool, ref, signal);
        if (version) snapshots.push(version.metadata);
      } catch (error) {
        if (id || !(error instanceof ApiFailure) ||
          !["REFERENCE_EXPIRED", "SNAPSHOT_UNAVAILABLE"].includes(error.detail.code)) throw error;
      }
    }
    snapshots.sort((a, b) => b.quoteDate.localeCompare(a.quoteDate) || Date.parse(b.capturedAt) - Date.parse(a.capturedAt) ||
      a.ref.id.localeCompare(b.ref.id));
    if (id && !snapshots.length) throw fail("NOT_FOUND", "快照不存在或不可见");
    return { snapshots, latestReadyId: snapshots.find(({ status }) => status === "ready")?.ref.id ?? null };
  }

  async loadSnapshot(subject: AccessSubject, pool: PoolRef, ref: SnapshotRef, signal?: AbortSignal) {
    const current = await this.store.read(indexKey(pool), signal);
    if (!index.parse(current?.value ?? []).some((candidate) => sameSnapshot(candidate, ref))) return null;
    return this.#open(subject, pool, ref, signal);
  }
}

export type ReadableSnapshot = NonNullable<Awaited<ReturnType<SnapshotRepository["loadSnapshot"]>>>;
