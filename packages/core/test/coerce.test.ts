import { describe, expect, it } from "vitest";
import { coerceValue } from "../src/coerce.js";

describe("coerceValue", () => {
  it("string trims", () => {
    expect(coerceValue("string", "  abc ")).toBe("abc");
    expect(coerceValue("string", null)).toBeNull();
  });

  it("number parses decimals and thousands separators", () => {
    expect(coerceValue("number", "42")).toBe(42);
    expect(coerceValue("number", "1,5")).toBe(1.5);
    expect(coerceValue("number", "1 234")).toBe(1234);
    expect(() => coerceValue("number", "abc")).toThrow(/number/);
  });

  it("money strips currency and normalizes separators", () => {
    expect(coerceValue("money", "180.00 EUR")).toBe(180);
    expect(coerceValue("money", "EUR 180.00")).toBe(180);
    expect(coerceValue("money", "1.234,56 €")).toBe(1234.56);
    expect(coerceValue("money", "$1,234.56")).toBe(1234.56);
  });

  it("date converts to ISO when parseable, keeps raw otherwise", () => {
    expect(coerceValue("date", "2026-12-24")).toBe("2026-12-24T00:00:00.000Z");
    expect(coerceValue("date", "not a date")).toBe("not a date");
  });
});
