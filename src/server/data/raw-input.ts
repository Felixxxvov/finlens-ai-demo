import { rawStateFallbackReason } from "@/contracts/catalog";
import type { RawInput, RawState, RawUnit, Reason } from "@/contracts/dto";

// Omitted reasons use the state default. Metric and threshold reasons are derived later.
const otherReasons: Partial<Record<RawState, readonly Reason[]>> = {
  missing: ["MISSING_BAR", "INTERIOR_GAP"],
  transport_error: ["UPSTREAM_UNAVAILABLE"],
};

export function checkRawInput(input: RawInput, expectedUnit?: RawUnit): RawInput {
  const { state, reason } = input;
  if (state !== "available") {
    const fallback = rawStateFallbackReason[state];
    return reason === undefined || reason === fallback || otherReasons[state]?.includes(reason)
      ? input : { ...input, reason: fallback };
  }
  if (reason === "TIME_UNVERIFIED") return { ...input, state: "unverified_time" };
  if (input.rawValue === null) return { ...input, state: "missing", reason: "MISSING_FIELD" };
  if (reason !== undefined || (expectedUnit !== undefined && input.unit !== expectedUnit)) {
    return { ...input, state: "invalid", reason: "INVALID_VALUE" };
  }
  return input;
}
