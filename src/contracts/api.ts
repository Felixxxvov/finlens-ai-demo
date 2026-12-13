import { z } from "zod";
import {
  ApiErrorSchema, CodeSchema, DateTimeSchema, HashSchema, IdSchema, IssueSchema, MetricDefinitionSchema,
  MetricEvidenceSchema, PoolRefSchema, FinancialSnapshotSchema, ScreeningResultSchema, SnapshotRefSchema,
  StockResultSchema, StockUniverseSchema, StrategyDiffSchema, StrategySchema,
  UserIntentSchema,
} from "./dto";

export const CONTRACT_VERSION = "v1";
export const CONTRACT_HEADER = "X-FinLens-Contract";
export const REQUEST_ID_HEADER = "X-Request-Id";
export const CSRF_HEADER = "X-CSRF-Token";
export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const RequestIdSchema = z.uuid();
export const WorkspaceIdSchema = IdSchema;
const TokenSchema = z.string().min(1).max(4096);

export const IntentRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("parse"),
    workspaceId: WorkspaceIdSchema,
    text: z.string().min(1).max(2000),
    universe: PoolRefSchema,
  }),
  z.strictObject({
    action: z.literal("clarify"),
    workspaceId: WorkspaceIdSchema,
    intentId: IdSchema,
    revision: z.int().min(1).max(2147483647),
    questionId: IdSchema,
    answer: z.union([
      z.strictObject({ optionId: IdSchema }),
      z.strictObject({ text: z.string().min(1).max(500) }),
    ]),
  }),
]);
export type IntentRequest = z.infer<typeof IntentRequestSchema>;

export const StrategyRequestSchema = z.strictObject({
  action: z.enum(["validate", "confirm"]),
  workspaceId: WorkspaceIdSchema,
  strategy: StrategySchema,
});
export type StrategyRequest = z.infer<typeof StrategyRequestSchema>;

const runInput = {
  workspaceId: WorkspaceIdSchema,
  strategy: StrategySchema,
  confirmationToken: TokenSchema,
  snapshot: SnapshotRefSchema,
};
export const RunRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("screen"), ...runInput }),
  z.strictObject({ action: z.literal("diff"), ...runInput, baseRunId: IdSchema }),
]);
export type RunRequest = z.infer<typeof RunRequestSchema>;

export const CatalogQuerySchema = z.strictObject({});
export const CatalogDataSchema = z.strictObject({
  metricVersion: IdSchema,
  metrics: MetricDefinitionSchema.array().max(9),
  universes: StockUniverseSchema.array().max(3),
});

export const SnapshotQuerySchema = z.strictObject({
  universeId: IdSchema,
  universeVersion: IdSchema,
  snapshotId: IdSchema.optional(),
});
export const SnapshotDataSchema = z.strictObject({
  snapshots: FinancialSnapshotSchema.array(),
  latestReadyId: IdSchema.nullable(),
});

export const ValidationDataSchema = z.discriminatedUnion("valid", [
  z.strictObject({ valid: z.literal(true), issues: z.tuple([]), ruleHash: HashSchema }),
  z.strictObject({ valid: z.literal(false), issues: IssueSchema.array().min(1).max(30), ruleHash: z.null() }),
]);
export const ConfirmationDataSchema = z.strictObject({
  valid: z.literal(true),
  issues: z.tuple([]),
  ruleHash: HashSchema,
  confirmation: z.strictObject({ token: TokenSchema, expiresAt: DateTimeSchema }),
});

export const EvidenceParamsSchema = z.strictObject({ runId: IdSchema, code: CodeSchema });
export const EvidenceQuerySchema = z.strictObject({ evidenceId: IdSchema.optional() });
export const EvidenceDataSchema = z.strictObject({
  runId: IdSchema,
  stock: StockResultSchema,
  evidence: MetricEvidenceSchema.array().min(1).max(20),
});

export const ErrorResponseSchema = z.strictObject({
  status: z.literal("error"),
  requestId: RequestIdSchema,
  error: ApiErrorSchema,
});
export function apiResponseSchema<S extends z.ZodType>(data: S) {
  return z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("ok"), requestId: RequestIdSchema, data }),
    ErrorResponseSchema,
  ]);
}
export type ApiResponse<T> =
  | { status: "ok"; requestId: string; data: T }
  | z.infer<typeof ErrorResponseSchema>;

export const SessionRequestSchema = z.strictObject({});
export const SessionDataSchema = z.strictObject({
  csrfToken: TokenSchema,
  expiresAt: DateTimeSchema,
});
export type SessionData = z.infer<typeof SessionDataSchema>;

export const businessRoutes = {
  intent: { method: "POST", path: "/api/intent", request: IntentRequestSchema, response: apiResponseSchema(UserIntentSchema) },
  catalog: { method: "GET", path: "/api/catalog", query: CatalogQuerySchema, response: apiResponseSchema(CatalogDataSchema) },
  snapshots: { method: "GET", path: "/api/snapshots", query: SnapshotQuerySchema, response: apiResponseSchema(SnapshotDataSchema) },
  strategy: {
    method: "POST", path: "/api/strategy", request: StrategyRequestSchema,
    validate: apiResponseSchema(ValidationDataSchema), confirm: apiResponseSchema(ConfirmationDataSchema),
  },
  runs: {
    method: "POST", path: "/api/runs", request: RunRequestSchema,
    screen: apiResponseSchema(ScreeningResultSchema), diff: apiResponseSchema(StrategyDiffSchema),
  },
  evidence: {
    method: "GET", path: "/api/runs/[runId]/evidence/[code]", params: EvidenceParamsSchema,
    query: EvidenceQuerySchema, response: apiResponseSchema(EvidenceDataSchema),
  },
} as const;

export type CatalogData = z.infer<typeof CatalogDataSchema>;
export type SnapshotQuery = z.infer<typeof SnapshotQuerySchema>;
export type SnapshotData = z.infer<typeof SnapshotDataSchema>;
export type ValidationData = z.infer<typeof ValidationDataSchema>;
export type ConfirmationData = z.infer<typeof ConfirmationDataSchema>;
export type EvidenceParams = z.infer<typeof EvidenceParamsSchema>;
export type EvidenceQuery = z.infer<typeof EvidenceQuerySchema>;
export type EvidenceData = z.infer<typeof EvidenceDataSchema>;
