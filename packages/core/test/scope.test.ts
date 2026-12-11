import { describe, expect, it } from "vitest";
import { resolveTemplate, resolveValue, type Scope } from "../src/scope.js";
import { AppError } from "../src/errors.js";

const scope: Scope = {
  values: { priceByType: { single: 80, double: 110 }, apiBase: "https://mock.test" },
  params: { propId: "1001" },
  vars: { extracted: "saved" },
  loopVars: [{ room: { name: "Family Suite" }, index: 0 }],
};

describe("resolveTemplate", () => {
  it("resolves values, params, vars and loop vars", () => {
    expect(resolveTemplate("{{values.apiBase}}/p/{{params.propId}}", scope)).toBe("https://mock.test/p/1001");
    expect(resolveTemplate("{{extracted}}", scope)).toBe("saved");
    expect(resolveTemplate("{{room.name}}", scope)).toBe("Family Suite");
  });

  it("resolves lookup tables and numbers", () => {
    expect(resolveTemplate("{{values.priceByType.single}}", scope)).toBe("80");
  });

  it("throws on unresolved variables", () => {
    expect(() => resolveTemplate("{{values.nope}}", scope)).toThrow(AppError);
  });

  it("innermost loop var wins", () => {
    const s: Scope = { ...scope, loopVars: [{ item: "outer" }, { item: "inner" }] };
    expect(resolveTemplate("{{item}}", s)).toBe("inner");
  });
});

describe("resolveValue", () => {
  it("recurses into objects and arrays", () => {
    expect(resolveValue({ a: "{{params.propId}}", list: ["{{extracted}}", 5] }, scope)).toEqual({
      a: "1001",
      list: ["saved", 5],
    });
  });

  it("leaves non-strings untouched", () => {
    expect(resolveValue(42, scope)).toBe(42);
    expect(resolveValue(null, scope)).toBe(null);
  });
});
