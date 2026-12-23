export type ErrorCode =
  | "UNAUTHORIZED" | "INVALID_INPUT" | "NOT_FOUND" | "RATE_LIMITED" | "EMAIL_TAKEN"
  | "RESTAURANT_CLOSED" | "OUT_OF_AREA" | "DIET_CONFLICT" | "ALLERGEN_CONFLICT"
  | "ALLERGEN_UNVERIFIABLE" | "CART_RESTAURANT_CONFLICT" | "CART_EMPTY" | "OVER_MAX_TOTAL"
  | "INVALID_CONFIRMATION" | "CONFIRMATION_EXPIRED" | "CONFIRMATION_USED" | "CART_CHANGED"
  | "RECONFIRMATION_REQUIRED" | "NOT_CANCELLABLE" | "BUSY" | "GROUP_CLOSED" | "VOICE_FAILED";

const STATUS: Partial<Record<ErrorCode, number>> = {
  UNAUTHORIZED: 401, INVALID_INPUT: 400, NOT_FOUND: 404, RATE_LIMITED: 429, VOICE_FAILED: 503,
};

/** A refusal the caller should see. Anything else that throws is a bug. */
export class AppError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
  }
  get status() {
    return STATUS[this.code] ?? 409;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}
