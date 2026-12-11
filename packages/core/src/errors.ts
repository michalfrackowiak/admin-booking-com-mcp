/**
 * Error taxonomy for the whole project. Every error carries a stable `code`
 * so MCP tools and the admin panel can branch on it without parsing messages.
 */

import { ZodError } from "zod";

export type ErrorCode =
  | "E_BROWSER_NOT_ATTACHED"
  | "E_BROWSER_LAUNCH_FAILED"
  | "E_BROWSER_ATTACH_FAILED"
  | "E_SESSION_LOGGED_OUT"
  | "E_SESSION_CHALLENGE"
  | "E_STEP_FAILED"
  | "E_STEP_TIMEOUT"
  | "E_LOCATOR_NOT_FOUND"
  | "E_ASSERTION_FAILED"
  | "E_SCHEMA_VALIDATION"
  | "E_STORAGE"
  | "E_RUN_CONFLICT"
  | "E_RUN_CANCELLED"
  | "E_RUN_PAUSED"
  | "E_CONFIRM_REQUIRED"
  | "E_EXPRESSION"
  | "E_EXPORT_FAILED"
  | "E_CONFIG"
  | "E_INTERNAL";

const RETRYABLE: ReadonlySet<ErrorCode> = new Set([
  "E_STEP_TIMEOUT",
  "E_LOCATOR_NOT_FOUND",
  "E_BROWSER_ATTACH_FAILED",
]);

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }

  toJSON() {
    return { code: this.code, message: this.message, details: this.details };
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

/** Normalize an unknown thrown value into an AppError. */
export function toAppError(e: unknown): AppError {
  if (isAppError(e)) return e;
  if (e instanceof ZodError) {
    return new AppError("E_SCHEMA_VALIDATION", "Schema validation failed", {
      issues: e.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const message = e instanceof Error ? e.message : String(e);
  return new AppError("E_INTERNAL", message);
}
