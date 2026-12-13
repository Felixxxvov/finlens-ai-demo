import { z } from "zod";
import { DecimalSchema, MetricIdSchema, OperatorSchema, UnitSchema } from "./dto";

const IntentIssueSchema = z.enum([
  "AMBIGUOUS_METRIC", "MISSING_THRESHOLD", "UNSUPPORTED_SCOPE", "UNSUPPORTED_METRIC",
  "UNSUPPORTED_BASIS", "UNSUPPORTED_LOGIC", "ADVICE_OR_PREDICTION", "UNMAPPED",
]);

export const ModelCandidateSchema = z.strictObject({
  metricId: MetricIdSchema,
  op: OperatorSchema.nullable(),
  threshold: DecimalSchema.nullable(),
  unit: UnitSchema,
});

export const ModelFragmentSchema = z.strictObject({
  quote: z.string().min(1).max(500),
  state: z.enum(["mapped", "needs_input", "unsupported"]),
  candidates: MetricIdSchema.array().max(9),
  conditions: ModelCandidateSchema.array().max(5),
  issueCode: IntentIssueSchema.nullable(),
});

export const ModelOutputSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("initial"),
    fragments: ModelFragmentSchema.array().min(1).max(20),
    questionIndex: z.int().min(0).max(19).nullable(),
  }),
  z.strictObject({
    kind: z.literal("answer"),
    replacement: ModelFragmentSchema.array().min(1).max(3),
    questionIndex: z.int().min(0).max(2).nullable(),
  }),
]);
export type ModelOutput = z.infer<typeof ModelOutputSchema>;
