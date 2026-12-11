import { describe, expect, it } from "vitest";
import { AppError, toAppError, isAppError } from "../src/errors.js";

describe("error taxonomy", () => {
  it("marks timeout and locator errors retryable", () => {
    expect(new AppError("E_STEP_TIMEOUT", "t").retryable).toBe(true);
    expect(new AppError("E_LOCATOR_NOT_FOUND", "l").retryable).toBe(true);
    expect(new AppError("E_ASSERTION_FAILED", "a").retryable).toBe(false);
  });

  it("serializes to JSON with code and details", () => {
    const e = new AppError("E_SCHEMA_VALIDATION", "bad", { step: 3 });
    expect(e.toJSON()).toEqual({ code: "E_SCHEMA_VALIDATION", message: "bad", details: { step: 3 } });
  });

  it("wraps unknown errors", () => {
    const wrapped = toAppError(new Error("boom"));
    expect(wrapped.code).toBe("E_INTERNAL");
    expect(isAppError(wrapped)).toBe(true);
  });
});
