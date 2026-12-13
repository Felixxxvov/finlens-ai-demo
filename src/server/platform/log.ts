import "server-only";
import { RequestIdSchema } from "@/contracts/api";
import { ApiCodeSchema, IdSchema } from "@/contracts/dto";
import { z } from "zod";

const EventSchema = z.object({
  requestId: RequestIdSchema,
  operation: z.enum(["bootstrap", "catalog", "snapshots", "intent", "strategy", "screen", "diff", "evidence", "refresh"]),
  elapsedMs: z.number().finite().nonnegative(),
  outcome: z.enum(["ok", "error"]),
  errorCode: ApiCodeSchema.optional(),
  version: IdSchema.optional(),
});
export type SafeLogEvent = z.infer<typeof EventSchema>;

export function logEvent(event: SafeLogEvent, output: (record: string) => void = console.info) {
  const safe = EventSchema.safeParse(event);
  if (safe.success) output(JSON.stringify(safe.data));
}
