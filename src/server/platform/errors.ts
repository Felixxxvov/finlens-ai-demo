import "server-only";
import type { ApiCode, ApiError } from "@/contracts/dto";

export const httpStatus = {
  BAD_REQUEST: 400, SESSION_REQUIRED: 401, ACCESS_DENIED: 403,
  NOT_FOUND: 404, REFERENCE_EXPIRED: 410, UNSUPPORTED_VERSION: 409,
  STRATEGY_INVALID: 422, CONFIRMATION_REQUIRED: 409, STALE_CONTEXT: 409, BUSY: 409,
  IDEMPOTENCY_CONFLICT: 409, SNAPSHOT_UNAVAILABLE: 503, SNAPSHOT_STALE: 409,
  DIFF_NOT_REPRODUCIBLE: 409, DIFF_NOT_SINGLE_THRESHOLD: 409, RATE_LIMIT: 429,
  LLM_AUTH: 503, LLM_BALANCE: 503, LLM_RATE_LIMIT: 429, LLM_INVALID_OUTPUT: 502,
  LLM_TIMEOUT: 504, LLM_UPSTREAM: 502, DATA_UNAVAILABLE: 503, TIMEOUT: 504, INTERNAL: 500,
} as const satisfies Record<ApiCode, number>;

export class ApiFailure extends Error {
  readonly status: number;

  constructor(readonly detail: ApiError, status: number = httpStatus[detail.code]) {
    super(detail.message);
    this.status = status;
  }
}

export function fail(code: ApiCode, message: string, retryable = false): ApiFailure {
  return new ApiFailure({ code, message, retryable });
}
