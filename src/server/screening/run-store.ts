import "server-only";
import { z } from "zod";
import { DateTimeSchema, ExecutedRuleSchema, HashSchema, IdSchema, SnapshotRefSchema } from "@/contracts/dto";
import { writeRetained, type DataStore } from "@/server/data/retention";
import { fail } from "@/server/platform/errors";
import type { WorkspaceScope } from "@/server/platform/session";

const record = z.strictObject({
  runId: IdSchema, executedAt: DateTimeSchema, engineVersion: IdSchema, digest: HashSchema, ruleHash: HashSchema,
  rule: ExecutedRuleSchema, snapshot: SnapshotRefSchema, subjectId: IdSchema, sessionId: z.uuid(), workspaceId: IdSchema,
  retainUntil: z.int().positive(), baseRunId: IdSchema.optional(),
});
export type RunRecord = z.infer<typeof record>;

export class RunStore {
  constructor(private readonly store: DataStore) {}

  async write(run: RunRecord, fixture: boolean, signal?: AbortSignal) {
    const saved = await writeRetained(this.store, `runs-v1/${run.runId}`, record.parse(run), run.retainUntil, fixture, signal);
    if (!saved.written) throw fail("INTERNAL", "运行版本重复");
  }

  async read(runId: string, subjectId: string, signal?: AbortSignal) {
    const value = await this.store.read(`runs-v1/${runId}`, signal);
    if (!value) return null;
    const run = record.parse(value.value);
    return run.runId === runId && run.subjectId === subjectId ? run : null;
  }

  async inWorkspace(runId: string, scope: WorkspaceScope, signal?: AbortSignal) {
    const run = await this.read(runId, scope.subjectId, signal);
    return run?.workspaceId === scope.workspaceId && run.sessionId === scope.sessionId ? run : null;
  }
}
