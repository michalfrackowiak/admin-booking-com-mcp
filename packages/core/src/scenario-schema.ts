import { z } from "zod";
import { AppError } from "./errors.js";

/** Schema version of the scenario DSL. Bump on breaking changes. */
export const SCENARIO_SCHEMA_VERSION = 1;

/**
 * A locator is a *list of candidates* (roadmap §4): replay tries them in order
 * and heals when earlier candidates stop matching. A plain string is shorthand
 * for a single CSS candidate.
 */
export const locatorCandidateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("role"), role: z.string(), name: z.string().optional() }),
  z.object({ kind: z.literal("label"), label: z.string() }),
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("testId"), testId: z.string() }),
  z.object({ kind: z.literal("css"), css: z.string() }),
  z.object({ kind: z.literal("xpath"), xpath: z.string() }),
]);

export const locatorSchema = z.union([
  z.string(),
  locatorCandidateSchema, // convenience: a single bare candidate
  z.array(locatorCandidateSchema),
]);
export type Locator = z.infer<typeof locatorSchema>;
export type LocatorCandidate = z.infer<typeof locatorCandidateSchema>;

const stepBase = {
  id: z.string().optional(), // auto-filled (nanoid-style) when absent
  label: z.string().optional(),
  enabled: z.boolean().default(true),
  /** Guard evaluated before the step runs (expression engine, Phase 4). */
  when: z.string().optional(),
  /** Error policy for this step. */
  onError: z.enum(["stop", "continue", "retry"]).default("stop"),
  /** Per-step timeout override in ms. */
  timeoutMs: z.number().int().min(100).optional(),
};

/** Nested steps are validated recursively at runtime (see parseSteps). */
const nestedSteps = z.array(z.unknown()).default([]);

const groupSchema = z.object({ ...stepBase, type: z.literal("group"), steps: nestedSteps });
const ifSchema = z.object({
  ...stepBase,
  type: z.literal("if"),
  cond: z.string(),
  then: nestedSteps,
  else: z.array(z.unknown()).optional(),
});
const forEachSchema = z.object({
  ...stepBase,
  type: z.literal("forEach"),
  list: z.object({
    locator: locatorSchema.optional(),
    valueRef: z.string().optional(),
    itemAs: z.string().default("item"),
  }),
  do: nestedSteps,
  maxIterations: z.number().int().min(1).optional(),
});
const callScenarioSchema = z.object({
  ...stepBase,
  type: z.literal("callScenario"),
  scenarioId: z.string(),
  params: z.record(z.unknown()).optional(),
});

const stepUnionSchema = z.discriminatedUnion("type", [
  z.object({ ...stepBase, type: z.literal("navigate"), url: z.string() }),
  z.object({ ...stepBase, type: z.literal("click"), locator: locatorSchema, within: locatorSchema.optional() }),
  z.object({
    ...stepBase,
    type: z.literal("fill"),
    locator: locatorSchema,
    value: z.string(),
    within: locatorSchema.optional(),
    secret: z.boolean().default(false),
  }),
  z.object({
    ...stepBase,
    type: z.literal("select"),
    locator: locatorSchema,
    value: z.string(),
    within: locatorSchema.optional(),
  }),
  z.object({ ...stepBase, type: z.literal("check"), locator: locatorSchema, checked: z.boolean().default(true) }),
  z.object({ ...stepBase, type: z.literal("press"), locator: locatorSchema.optional(), key: z.string() }),
  z.object({ ...stepBase, type: z.literal("wait"), ms: z.number().int().min(0).optional(), selector: locatorSchema.optional() }),
  z.object({
    ...stepBase,
    type: z.literal("assert"),
    locator: locatorSchema.optional(),
    kind: z.enum(["visible", "hidden", "text", "url"]),
    value: z.string().optional(),
  }),
  z.object({
    ...stepBase,
    type: z.literal("extract"),
    locator: locatorSchema,
    within: locatorSchema.optional(),
    attr: z.enum(["text", "value", "href"]).default("text"),
    into: z.string(),
  }),
  z.object({
    ...stepBase,
    type: z.literal("extractTable"),
    locator: locatorSchema,
    fields: z.array(
      z.object({
        name: z.string(),
        locator: locatorSchema.optional(), // relative to the row; default: whole row text
        valueRef: z.string().optional(), // or a scope reference (e.g. vars.propertyId)
        attr: z.enum(["text", "value", "href"]).default("text"),
        type: z.enum(["string", "number", "money", "date"]).default("string"),
      }),
    ),
    into: z.string(),
    dedupeKey: z.string().optional(), // record field name to deduplicate on
  }),
  z.object({ ...stepBase, type: z.literal("setValue"), name: z.string(), value: z.unknown() }),
  z.object({ ...stepBase, type: z.literal("export"), name: z.string(), format: z.enum(["json", "csv", "xlsx"]).default("json") }),
  z.object({ ...stepBase, type: z.literal("confirm"), message: z.string() }),
  z.object({ ...stepBase, type: z.literal("log"), message: z.string(), level: z.enum(["debug", "info", "warn"]).default("info") }),
  z.object({ ...stepBase, type: z.literal("break") }),
  z.object({ ...stepBase, type: z.literal("continue") }),
  groupSchema,
  ifSchema,
  forEachSchema,
  callScenarioSchema,
]);

export type StepInput = z.input<typeof stepUnionSchema>;
/** A validated step; nested containers still hold unknown[] until parseSteps. */
export type AnyStep = z.infer<typeof stepUnionSchema> & { steps?: unknown[] };

/**
 * Recursively validate steps. The Zod schema stays the single source of truth;
 * recursion over nested containers happens here so the top-level schema can
 * stay a plain discriminated union.
 */
export function parseSteps(steps: unknown[], idPrefix = ""): AnyStep[] {
  return steps.map((raw, index) => {
    const step = stepUnionSchema.parse(raw) as AnyStep;
    if (step.type === "wait" && step.ms === undefined && step.selector === undefined) {
      throw new AppError("E_SCHEMA_VALIDATION", "wait step needs ms or selector");
    }
    // stable auto-ids so run events correlate to steps even after edits (roadmap_v2 R3)
    // top level: s1, s2, …; nested: s1.2, s1.2.3, …
    if (!step.id) (step as { id: string }).id = idPrefix ? `${idPrefix}${index + 1}` : `s${index + 1}`;
    if (step.type === "group") {
      (step as { steps: unknown[] }).steps = parseSteps(step.steps ?? [], `${step.id}.`);
    } else if (step.type === "if") {
      (step as { then: unknown[] }).then = parseSteps(step.then ?? [], `${step.id}.`);
      if (step.else) (step as { else: unknown[] }).else = parseSteps(step.else, `${step.id}.`);
    } else if (step.type === "forEach") {
      (step as { do: unknown[] }).do = parseSteps(step.do ?? [], `${step.id}.`);
    }
    return step;
  });
}

export const scenarioSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  schemaVersion: z.literal(SCENARIO_SCHEMA_VERSION).default(SCENARIO_SCHEMA_VERSION),
  /** Value store: plain values and lookup tables, referenced as {{values.x.y}}. */
  values: z.record(z.unknown()).default({}),
  steps: z.array(z.unknown()).default([]),
  tags: z.array(z.string()).default([]),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export interface Scenario {
  id: string;
  name: string;
  description: string;
  schemaVersion: typeof SCENARIO_SCHEMA_VERSION;
  values: Record<string, unknown>;
  steps: AnyStep[];
  tags: string[];
  createdAt?: string;
  updatedAt?: string;
}

/** Parse and fully validate a scenario from untrusted data. */
export function parseScenario(raw: unknown): Scenario {
  const base = scenarioSchema.parse(raw);
  return { ...base, steps: parseSteps(base.steps) } as Scenario;
}

export type StepType = AnyStep["type"];
