import { describe, expect, it } from "vitest";
import { evaluateExpression, evaluateCondition } from "../src/expressions.js";
import type { Scope } from "../src/scope.js";
import { AppError } from "../src/errors.js";

const scope: Scope = {
  values: { priceByType: { single: 80, double: 110 }, rooms: ["a", "b", "c"], name: "Seaside Inn" },
  params: { propId: "1001", dryRun: true },
  vars: { extracted: "Saved successfully" },
  loopVars: [{ room: { index: 1, text: "Double Standard 110" } }],
};

describe("evaluateExpression — literals and identifiers", () => {
  it("numbers, strings, booleans, null", () => {
    expect(evaluateExpression("42", scope)).toBe(42);
    expect(evaluateExpression("'abc'", scope)).toBe("abc");
    expect(evaluateExpression('"x"', scope)).toBe("x");
    expect(evaluateExpression("true", scope)).toBe(true);
    expect(evaluateExpression("null", scope)).toBe(null);
  });

  it("dotted identifiers from all scopes", () => {
    expect(evaluateExpression("values.priceByType.single", scope)).toBe(80);
    expect(evaluateExpression("params.propId", scope)).toBe("1001");
    expect(evaluateExpression("vars.extracted", scope)).toBe("Saved successfully");
    expect(evaluateExpression("room.index", scope)).toBe(1);
  });

  it("unknown identifiers resolve to undefined (falsy)", () => {
    expect(evaluateExpression("values.nope", scope)).toBeUndefined();
    expect(evaluateCondition("values.nope", scope)).toBe(false);
  });
});

describe("evaluateExpression — operators", () => {
  it("arithmetic with precedence and parens", () => {
    expect(evaluateExpression("2 + 3 * 4", scope)).toBe(14);
    expect(evaluateExpression("(2 + 3) * 4", scope)).toBe(20);
    expect(evaluateExpression("10 % 3", scope)).toBe(1);
    expect(evaluateExpression("-room.index + 10", scope)).toBe(9);
    expect(evaluateExpression('"a" + "b"', scope)).toBe("ab");
  });

  it("comparisons coerce strings/numbers", () => {
    expect(evaluateExpression("params.propId == '1001'", scope)).toBe(true);
    expect(evaluateExpression("values.priceByType.single < 100", scope)).toBe(true);
    expect(evaluateExpression("values.priceByType.single != 80", scope)).toBe(false);
  });

  it("logical operators short-circuit", () => {
    expect(evaluateExpression("true && false", scope)).toBe(false);
    expect(evaluateExpression("false || 'x'", scope)).toBe("x");
    expect(evaluateExpression("!params.dryRun", scope)).toBe(false);
  });

  it("rejects malformed expressions", () => {
    expect(() => evaluateExpression("1 +", scope)).toThrow(AppError);
    expect(() => evaluateExpression("(1", scope)).toThrow(AppError);
    expect(() => evaluateExpression("a; drop table", scope)).toThrow(AppError);
  });
});

describe("evaluateExpression — helpers", () => {
  it("string helpers", () => {
    expect(evaluateExpression("contains(vars.extracted, 'Saved')", scope)).toBe(true);
    expect(evaluateExpression("contains(room.text, 'Standard')", scope)).toBe(true);
    expect(evaluateExpression("upper(values.name)", scope)).toBe("SEASIDE INN");
    expect(evaluateExpression("startsWith(values.name, 'Sea')", scope)).toBe(true);
  });

  it("list helpers", () => {
    expect(evaluateExpression("count(values.rooms)", scope)).toBe(3);
    expect(evaluateExpression("isEmpty(values.rooms)", scope)).toBe(false);
    expect(evaluateExpression("isEmpty(values.nothing)", scope)).toBe(true);
  });

  it("numeric helpers", () => {
    expect(evaluateExpression("round(7 / 2)", scope)).toBe(4);
    expect(evaluateExpression("min(3, 1, 2)", scope)).toBe(1);
  });

  it("unknown function is rejected (sandbox)", () => {
    expect(() => evaluateExpression("eval('1')", scope)).toThrow(AppError);
    expect(() => evaluateExpression("fetch('http://x')", scope)).toThrow(AppError);
  });
});

describe("evaluateCondition", () => {
  it("coerces to boolean", () => {
    expect(evaluateCondition("count(values.rooms) > 2", scope)).toBe(true);
    expect(evaluateCondition("contains(values.name, 'Mountain')", scope)).toBe(false);
  });
});
