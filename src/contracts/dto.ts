import { z } from "zod";

// Web and local-storage wire shapes. Domain and authorization checks run at the server boundary.

export const IdSchema = z.string().regex(new RegExp("^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$"));
export type Id = z.infer<typeof IdSchema>;

export const HashSchema = z.string().regex(new RegExp("^[a-f0-9]{64}$"));
export type Hash = z.infer<typeof HashSchema>;

export const DateOnlySchema = z.iso.date();
export type DateOnly = z.infer<typeof DateOnlySchema>;

export const DateTimeSchema = z.iso.datetime().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
export type DateTime = z.infer<typeof DateTimeSchema>;

export const DecimalSchema = z.string().regex(new RegExp("^(?:0|-?(?:[1-9][0-9]*(?:\\.[0-9]*[1-9])?|0\\.[0-9]*[1-9]))$")).max(86);
export type Decimal = z.infer<typeof DecimalSchema>;

export const CodeSchema = z.string().regex(new RegExp("^[0-9]{6}\\.(SH|SZ)$"));
export type Code = z.infer<typeof CodeSchema>;

export const MetricIdSchema = z.enum(["revenue_yoy","profit_yoy","pe_ttm","volatility_20d","max_drawdown_60d","roe","gross_margin","pb_mrq","return_60d"]);
export type MetricId = z.infer<typeof MetricIdSchema>;

export const OperatorSchema = z.enum(["gt","gte","lt","lte","eq"]);
export type Operator = z.infer<typeof OperatorSchema>;

export const UnitSchema = z.enum(["pct","multiple"]);
export type Unit = z.infer<typeof UnitSchema>;

export const RawUnitSchema = z.enum(["CNY","CNY_per_share","shares","ratio","pct","multiple"]);
export type RawUnit = z.infer<typeof RawUnitSchema>;

export const DataLabelSchema = z.enum(["fixture","development_real","authorized_real","authorized_historical"]);
export type DataLabel = z.infer<typeof DataLabelSchema>;

export const IntentOriginSchema = z.enum(["live_model","fixture"]);
export type IntentOrigin = z.infer<typeof IntentOriginSchema>;

export const RawStateSchema = z.enum(["available","missing","suspended","conflict","stale","transport_error","invalid","insufficient_window","unverified_time"]);
export type RawState = z.infer<typeof RawStateSchema>;

export const ApplicabilitySchema = z.enum(["applicable","not_applicable","undetermined"]);
export type Applicability = z.infer<typeof ApplicabilitySchema>;

export const VerdictSchema = z.enum(["pass","fail","unknown"]);
export type Verdict = z.infer<typeof VerdictSchema>;

export const StockVerdictSchema = z.enum(["included","excluded","pending"]);
export type StockVerdict = z.infer<typeof StockVerdictSchema>;

export const ReasonSchema = z.enum(["THRESHOLD_MET","THRESHOLD_NOT_MET","PE_NON_POSITIVE","PB_NON_POSITIVE","BASE_NEGATIVE","BASE_ZERO","REVENUE_NON_POSITIVE","PROFIT_TO_LOSS","MISSING_FIELD","MISSING_BAR","SUSPENDED","WINDOW_SHORT","CONFLICT","STALE","TRANSPORT_ERROR","INVALID_VALUE","TIME_UNVERIFIED","INTERIOR_GAP","EVIDENCE_RESTRICTED","AUTHORIZATION_REQUIRED","SNAPSHOT_NOT_REPRODUCIBLE","UPSTREAM_UNAVAILABLE"]);
export type Reason = z.infer<typeof ReasonSchema>;

export const IssueCodeSchema = z.enum(["AMBIGUOUS_METRIC","MISSING_THRESHOLD","UNSUPPORTED_SCOPE","UNSUPPORTED_METRIC","UNSUPPORTED_BASIS","UNSUPPORTED_LOGIC","ADVICE_OR_PREDICTION","UNMAPPED","EMPTY_STRATEGY","INVALID_METRIC","INVALID_UNIT","INVALID_OPERATOR","INVALID_THRESHOLD","CONFLICTING_CONDITIONS","INTENT_UNRESOLVED","VERSION_MISMATCH"]);
export type IssueCode = z.infer<typeof IssueCodeSchema>;

export const ApiCodeSchema = z.enum(["BAD_REQUEST","SESSION_REQUIRED","ACCESS_DENIED","NOT_FOUND","REFERENCE_EXPIRED","UNSUPPORTED_VERSION","STRATEGY_INVALID","CONFIRMATION_REQUIRED","STALE_CONTEXT","BUSY","IDEMPOTENCY_CONFLICT","SNAPSHOT_UNAVAILABLE","SNAPSHOT_STALE","DIFF_NOT_REPRODUCIBLE","DIFF_NOT_SINGLE_THRESHOLD","RATE_LIMIT","LLM_AUTH","LLM_BALANCE","LLM_RATE_LIMIT","LLM_INVALID_OUTPUT","LLM_TIMEOUT","LLM_UPSTREAM","DATA_UNAVAILABLE","TIMEOUT","INTERNAL"]);
export type ApiCode = z.infer<typeof ApiCodeSchema>;

export const PoolRefSchema = z.strictObject({
  id: IdSchema,
  version: IdSchema,
});
export type PoolRef = z.infer<typeof PoolRefSchema>;

export const SnapshotRefSchema = z.strictObject({
  id: IdSchema,
  hash: HashSchema,
});
export type SnapshotRef = z.infer<typeof SnapshotRefSchema>;

export const SourceRefSchema = z.strictObject({
  provider: z.enum(["fuyao","baostock","issuer_filing","index_factsheet","exchange_calendar","fixture"]),
  locator: z.string().min(1).max(500),
  url: z.url().regex(new RegExp("^https://")).max(1000).optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const IssueSchema = z.strictObject({
  code: IssueCodeSchema,
  message: z.string().min(1).max(200),
  fragmentId: IdSchema.optional(),
  conditionIds: z.array(IdSchema).min(1).max(20).optional(),
});
export type Issue = z.infer<typeof IssueSchema>;

export const IntentFragmentSchema = z.strictObject({
  id: IdSchema,
  text: z.string().min(1).max(500),
  state: z.enum(["mapped","needs_input","unsupported"]),
  candidates: z.array(MetricIdSchema).max(9),
  issueCode: IssueCodeSchema.optional(),
});
export type IntentFragment = z.infer<typeof IntentFragmentSchema>;

export const ClarificationOptionSchema = z.strictObject({
  id: IdSchema,
  label: z.string().min(1).max(80),
  metricId: MetricIdSchema.optional(),
});
export type ClarificationOption = z.infer<typeof ClarificationOptionSchema>;

export const ClarificationSchema = z.strictObject({
  id: IdSchema,
  fragmentId: IdSchema,
  question: z.string().min(1).max(240),
  options: z.array(ClarificationOptionSchema).max(6),
  allowText: z.boolean(),
});
export type Clarification = z.infer<typeof ClarificationSchema>;

export const DomainSchema = z.strictObject({
  min: z.union([DecimalSchema, z.null()]),
  max: z.union([DecimalSchema, z.null()]),
  minInclusive: z.boolean(),
  maxInclusive: z.boolean(),
});
export type Domain = z.infer<typeof DomainSchema>;

export const MetricDefinitionSchema = z.strictObject({
  id: MetricIdSchema,
  label: z.string().min(1).max(80),
  priority: z.enum(["P0","P1"]),
  enabled: z.boolean(),
  unit: UnitSchema,
  basisId: IdSchema,
  formulaId: IdSchema,
  operators: z.array(OperatorSchema).min(1).max(5),
  domain: DomainSchema,
  displayDecimals: z.int().min(0).max(8),
});
export type MetricDefinition = z.infer<typeof MetricDefinitionSchema>;

export const StrategyConditionSchema = z.strictObject({
  id: IdSchema,
  metricId: MetricIdSchema,
  op: z.union([OperatorSchema, z.null()]),
  threshold: z.union([DecimalSchema, z.null()]),
  unit: UnitSchema,
  fragmentId: IdSchema.optional(),
});
export type StrategyCondition = z.infer<typeof StrategyConditionSchema>;

export const FragmentDecisionSchema = z.strictObject({
  fragmentId: IdSchema,
  action: z.enum(["map","discard"]),
  conditionIds: z.array(IdSchema).max(20),
});
export type FragmentDecision = z.infer<typeof FragmentDecisionSchema>;

export const IntentLinkSchema = z.strictObject({
  id: IdSchema,
  revision: z.int().min(1).max(2147483647),
  decisions: z.array(FragmentDecisionSchema).max(20),
});
export type IntentLink = z.infer<typeof IntentLinkSchema>;

export const StrategySchema = z.strictObject({
  id: IdSchema,
  revision: z.int().min(1).max(2147483647),
  logical: z.literal("and"),
  universe: PoolRefSchema,
  metricVersion: IdSchema,
  conditions: z.array(StrategyConditionSchema).max(20),
  intent: IntentLinkSchema.optional(),
});
export type Strategy = z.infer<typeof StrategySchema>;

export const UserIntentSchema = z.strictObject({
  id: IdSchema,
  revision: z.int().min(1).max(2147483647),
  origin: IntentOriginSchema,
  originalText: z.string().min(1).max(2000),
  state: z.enum(["needs_input","draft_ready","unsupported"]),
  fragments: z.array(IntentFragmentSchema).min(1).max(20),
  clarification: z.union([ClarificationSchema, z.null()]),
  draft: z.union([StrategySchema, z.null()]),
});
export type UserIntent = z.infer<typeof UserIntentSchema>;

export const StockSchema = z.strictObject({
  code: CodeSchema,
  name: z.string().min(1).max(80),
});
export type Stock = z.infer<typeof StockSchema>;

export const StockUniverseSchema = z.strictObject({
  ref: PoolRefSchema,
  label: z.string().min(1).max(100),
  purpose: z.enum(["development","official_candidate"]),
  selectionDate: DateOnlySchema,
  source: SourceRefSchema,
  dataLabel: DataLabelSchema,
  members: z.array(StockSchema).min(1).max(10),
});
export type StockUniverse = z.infer<typeof StockUniverseSchema>;

export const FinancialSnapshotSchema = z.strictObject({
  ref: SnapshotRefSchema,
  universe: PoolRefSchema,
  dataLabel: DataLabelSchema,
  status: z.enum(["ready","stale","unavailable"]),
  freshness: z.enum(["current_eod","historical_as_of","stale","unknown"]),
  reproducible: z.boolean(),
  saving: z.enum(["none","summary","summary_and_refs"]),
  quoteDate: DateOnlySchema,
  financePeriodEnd: DateOnlySchema,
  disclosureCutoff: DateTimeSchema,
  capturedAt: DateTimeSchema,
  calendarVersion: IdSchema,
  adjustment: z.literal("forward"),
  adjustmentVersion: IdSchema,
  metricVersion: IdSchema,
  normalizerVersion: IdSchema,
  sources: z.array(SourceRefSchema).min(1).max(10),
  readableUntil: DateTimeSchema.optional(),
  reason: ReasonSchema.optional(),
});
export type FinancialSnapshot = z.infer<typeof FinancialSnapshotSchema>;

export const RawInputSchema = z.strictObject({
  key: IdSchema,
  field: z.string().min(1).max(300),
  state: RawStateSchema,
  unit: RawUnitSchema,
  rawValue: z.union([DecimalSchema, z.null()]),
  source: SourceRefSchema,
  date: DateOnlySchema.optional(),
  reason: ReasonSchema.optional(),
  payloadHash: HashSchema.optional(),
  rawText: z.string().regex(new RegExp("^[+-]?[0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$")).max(100).optional(),
});
export type RawInput = z.infer<typeof RawInputSchema>;

export const WindowSchema = z.strictObject({
  start: DateOnlySchema,
  end: DateOnlySchema,
  expectedPoints: z.int().min(1).max(200),
  validPoints: z.int().min(0).max(200),
  adjustmentVersion: IdSchema.optional(),
});
export type Window = z.infer<typeof WindowSchema>;

export const FinancialTimingSchema = z.strictObject({
  periodEnd: DateOnlySchema,
  comparisonPeriodEnd: DateOnlySchema.optional(),
  disclosedDate: z.union([DateOnlySchema, z.null()]),
  disclosedAt: DateTimeSchema.optional(),
  filingRevision: IdSchema,
});
export type FinancialTiming = z.infer<typeof FinancialTimingSchema>;

export const MetricEvidenceSchema = z.strictObject({
  id: IdSchema,
  snapshot: SnapshotRefSchema,
  code: CodeSchema,
  metricId: MetricIdSchema,
  sourceState: RawStateSchema,
  applicability: ApplicabilitySchema,
  reasons: z.array(ReasonSchema).max(10),
  unit: UnitSchema,
  basisId: IdSchema,
  formulaId: IdSchema,
  calculated: z.union([DecimalSchema, z.null()]),
  comparisonValue: z.union([DecimalSchema, z.null()]),
  display: z.union([z.string().min(1).max(100), z.null()]),
  visibility: z.enum(["values","source_only","restricted"]),
  sources: z.array(SourceRefSchema).max(10),
  inputs: z.array(RawInputSchema).max(200).optional(),
  financial: FinancialTimingSchema.optional(),
  quoteDate: DateOnlySchema.optional(),
  providerAsOf: DateTimeSchema.optional(),
  window: WindowSchema.optional(),
});
export type MetricEvidence = z.infer<typeof MetricEvidenceSchema>;

export const ConditionEvaluationSchema = z.strictObject({
  conditionId: IdSchema,
  metricId: MetricIdSchema,
  op: OperatorSchema,
  threshold: DecimalSchema,
  unit: UnitSchema,
  verdict: VerdictSchema,
  reasons: z.array(ReasonSchema).min(1).max(10),
  evidenceId: IdSchema,
  display: z.union([z.string().min(1).max(100), z.null()]),
});
export type ConditionEvaluation = z.infer<typeof ConditionEvaluationSchema>;

export const StockResultSchema = z.strictObject({
  stock: StockSchema,
  verdict: StockVerdictSchema,
  conditions: z.array(ConditionEvaluationSchema).min(1).max(20),
});
export type StockResult = z.infer<typeof StockResultSchema>;

export const CountsSchema = z.strictObject({
  included: z.int().min(0).max(10),
  excluded: z.int().min(0).max(10),
  pending: z.int().min(0).max(10),
});
export type Counts = z.infer<typeof CountsSchema>;

export const MetricCoverageSchema = z.strictObject({
  metricId: MetricIdSchema,
  comparable: z.int().min(0).max(10),
  notApplicable: z.int().min(0).max(10),
  undetermined: z.int().min(0).max(10),
});
export type MetricCoverage = z.infer<typeof MetricCoverageSchema>;

export const CompletedConditionSchema = z.strictObject({
  id: IdSchema,
  metricId: MetricIdSchema,
  op: OperatorSchema,
  threshold: DecimalSchema,
  unit: UnitSchema,
});
export type CompletedCondition = z.infer<typeof CompletedConditionSchema>;

export const ExecutedRuleSchema = z.strictObject({
  id: IdSchema,
  revision: z.int().min(1).max(2147483647),
  logical: z.literal("and"),
  universe: PoolRefSchema,
  metricVersion: IdSchema,
  conditions: z.array(CompletedConditionSchema).min(1).max(20),
});
export type ExecutedRule = z.infer<typeof ExecutedRuleSchema>;

export const SavedRefsSchema = z.strictObject({
  runId: IdSchema,
  snapshot: SnapshotRefSchema,
});
export type SavedRefs = z.infer<typeof SavedRefsSchema>;

export const SaveSummarySchema = z.strictObject({
  executedAt: DateTimeSchema,
  quoteDate: DateOnlySchema,
  dataLabel: DataLabelSchema,
  counts: CountsSchema,
  references: SavedRefsSchema.optional(),
});
export type SaveSummary = z.infer<typeof SaveSummarySchema>;

export const ScreeningResultSchema = z.strictObject({
  runId: IdSchema,
  strategy: ExecutedRuleSchema,
  ruleHash: HashSchema,
  snapshot: SnapshotRefSchema,
  dataLabel: DataLabelSchema,
  engineVersion: IdSchema,
  executedAt: DateTimeSchema,
  sampleCount: z.int().min(1).max(10),
  counts: CountsSchema,
  coverage: z.array(MetricCoverageSchema).min(1).max(9),
  stocks: z.array(StockResultSchema).min(1).max(10),
  saveProjection: z.union([SaveSummarySchema, z.null()]),
});
export type ScreeningResult = z.infer<typeof ScreeningResultSchema>;

export const DiffRowSchema = z.strictObject({
  code: CodeSchema,
  before: StockVerdictSchema,
  after: StockVerdictSchema,
  beforeCondition: ConditionEvaluationSchema,
  afterCondition: ConditionEvaluationSchema,
  remainingBlockers: z.array(ConditionEvaluationSchema).max(19),
});
export type DiffRow = z.infer<typeof DiffRowSchema>;

export const StrategyDiffSchema = z.strictObject({
  baseRunId: IdSchema,
  after: ScreeningResultSchema,
  snapshot: SnapshotRefSchema,
  changedConditionId: IdSchema,
  beforeThreshold: DecimalSchema,
  afterThreshold: DecimalSchema,
  beforeCounts: CountsSchema,
  rows: z.array(DiffRowSchema).min(1).max(10),
});
export type StrategyDiff = z.infer<typeof StrategyDiffSchema>;

export const SavedStrategySchema = z.strictObject({
  storageVersion: z.literal(1),
  id: IdSchema,
  name: z.string().min(1).max(80),
  savedAt: DateTimeSchema,
  strategy: ExecutedRuleSchema,
  summary: SaveSummarySchema,
});
export type SavedStrategy = z.infer<typeof SavedStrategySchema>;

export const ApiErrorSchema = z.strictObject({
  code: ApiCodeSchema,
  message: z.string().min(1).max(300),
  retryable: z.boolean(),
  retryAfterSeconds: z.int().min(1).max(3600).optional(),
  issues: z.array(IssueSchema).min(1).max(30).optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
