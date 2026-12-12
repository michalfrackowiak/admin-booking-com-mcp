import { describe, expect, it } from "vitest";
import { parseScenario, parseSteps, locatorSchema, SCENARIO_SCHEMA_VERSION, type AnyStep } from "../src/scenario-schema.js";

const validScenario = {
  id: "price-by-type",
  name: "Set room prices",
  values: { priceByType: { single: 80, double: 110, family: 160 } },
  steps: [
    { type: "navigate", url: "{{values.baseUrl}}" },
    { type: "fill", locator: ".price-input", value: "80" },
    {
      type: "forEach",
      list: { locator: "[data-room-row]", itemAs: "room" },
      do: [{ type: "log", message: "{{room.name}}" }],
    },
  ],
};

describe("parseScenario / parseSteps", () => {
  it("accepts a valid scenario and fills defaults", () => {
    const parsed = parseScenario(validScenario);
    expect(parsed.schemaVersion).toBe(SCENARIO_SCHEMA_VERSION);
    expect(parsed.description).toBe("");
    expect(parsed.tags).toEqual([]);
    expect(parsed.steps[1]).toMatchObject({ type: "fill", onError: "stop", enabled: true });
  });

  it("validates nested control-flow steps recursively", () => {
    const parsed = parseScenario({
      ...validScenario,
      steps: [
        {
          type: "group",
          steps: [
            { type: "if", cond: "x", then: [{ type: "log", message: "hi" }], else: [{ type: "log", message: "else" }] },
          ],
        },
      ],
    });
    const group = parsed.steps[0]!;
    const inner = (group.steps as unknown[])[0] as { type: string; then: unknown[] };
    expect(inner.type).toBe("if");
    expect((inner.then as unknown[])[0]).toMatchObject({ type: "log" });
  });

  it("rejects unknown step types anywhere in the tree", () => {
    expect(() => parseSteps([{ type: "teleport" }])).toThrow();
    expect(() =>
      parseSteps([{ type: "group", steps: [{ type: "teleport" }] }]),
    ).toThrow();
  });

  it("rejects wait without ms or selector", () => {
    expect(() => parseSteps([{ type: "wait" }])).toThrow(/wait step needs/);
    expect(parseSteps([{ type: "wait", ms: 100 }])[0]).toMatchObject({ type: "wait" });
  });

  it("accepts locator as string or ranked candidates", () => {
    expect(locatorSchema.parse(".price-input")).toEqual(".price-input");
    const candidates = locatorSchema.parse([
      { kind: "role", role: "button", name: "Save prices" },
      { kind: "css", css: "#save-prices" },
    ]);
    expect(candidates[0]).toMatchObject({ kind: "role" });
  });

  it("rejects invalid scenario (missing id)", () => {
    expect(() => parseScenario({ ...validScenario, id: undefined })).toThrow();
  });

  // Roadmap_v2 R3: stable auto-ids so run events correlate to steps even after
  // edits — top level s1, s2, …; nested containers s2.1, …; explicit ids kept.
  it("auto-assigns stable ids (s1, nested s1.2) when absent", () => {
    const parsed = parseScenario({
      id: "x",
      name: "x",
      steps: [
        { type: "log", message: "a" },
        {
          type: "forEach",
          list: { itemAs: "i" },
          do: [{ type: "log", message: "b" }],
        },
        {
          type: "if",
          cond: "true",
          then: [{ type: "log", message: "t" }],
          else: [{ type: "log", message: "e" }],
        },
        { type: "log", message: "c", id: "custom" },
      ],
    });
    expect(parsed.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3", "custom"]);
    expect((parsed.steps[1] as { do: AnyStep[] }).do[0]!.id).toBe("s2.1");
    // branches number independently under their parent (only one executes per run)
    expect((parsed.steps[2] as { then: AnyStep[] }).then[0]!.id).toBe("s3.1");
    expect((parsed.steps[2] as { else: AnyStep[] }).else[0]!.id).toBe("s3.1");
  });
});
