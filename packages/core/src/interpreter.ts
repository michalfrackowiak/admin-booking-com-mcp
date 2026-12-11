import { AppError, toAppError } from "./errors.js";
import type { AnyStep, Locator } from "./scenario-schema.js";
import { resolveValue, type Scope } from "./scope.js";
import type { RunController } from "./controller.js";
import type { StepExecutor } from "./executor.js";

export type RunEventLevel = "debug" | "info" | "warn" | "error";

export interface RunEvent {
  ts: string;
  level: RunEventLevel;
  stepId?: string;
  stepType?: AnyStep["type"];
  kind: "step_start" | "step_end" | "log" | "run_start" | "run_end";
  status?: "ok" | "skipped" | "failed" | "dry";
  message: string;
  data?: Record<string, unknown>;
}

export interface RunContext {
  scope: Scope;
  controller: RunController;
  dryRun: boolean;
  defaultTimeoutMs: number;
  emit: (event: Omit<RunEvent, "ts">) => void;
}

/** Step types the linear (Phase 2) interpreter handles. */
const LINEAR_TYPES = new Set([
  "navigate",
  "click",
  "fill",
  "select",
  "check",
  "press",
  "wait",
  "assert",
  "setValue",
  "log",
  "group",
]);

/** Steps that mutate extranet state — skipped (reported) in dry-run mode. */
const MUTATING_TYPES = new Set(["click", "fill", "select", "check", "press"]);

/**
 * The scenario interpreter. Phase 2 implements the linear step set plus groups;
 * control flow (if/forEach/callScenario) and extract/export/confirm are added
 * in later phases and throw a clear error here.
 */
export class Interpreter {
  constructor(private readonly executor: StepExecutor) {}

  async runScenario(scenario: { steps: AnyStep[]; values: Record<string, unknown> }, ctx: RunContext): Promise<void> {
    ctx.emit({ kind: "run_start", level: "info", message: "run started", data: { dryRun: ctx.dryRun } });
    try {
      await this.runSteps(scenario.steps, ctx);
      ctx.emit({ kind: "run_end", level: "info", status: "ok", message: "run finished" });
    } catch (e) {
      const err = toAppError(e);
      ctx.emit({ kind: "run_end", level: "error", status: "failed", message: err.message, data: err.toJSON() });
      throw err;
    }
  }

  async runSteps(steps: AnyStep[], ctx: RunContext): Promise<void> {
    for (const step of steps) {
      await ctx.controller.checkpoint();
      if (step.enabled === false) {
        ctx.emit({ kind: "step_end", level: "debug", stepId: step.id, stepType: step.type, status: "skipped", message: "step disabled" });
        continue;
      }
      if (!LINEAR_TYPES.has(step.type)) {
        throw new AppError("E_INTERNAL", `Step type "${step.type}" is not implemented yet (later roadmap phase)`, {
          stepId: step.id,
        });
      }
      await this.runStep(step, ctx);
    }
  }

  private async runStep(step: AnyStep, ctx: RunContext): Promise<void> {
    const timeoutMs = step.timeoutMs ?? ctx.defaultTimeoutMs;
    ctx.emit({ kind: "step_start", level: "debug", stepId: step.id, stepType: step.type, message: step.label ?? step.type });

    if (ctx.dryRun && MUTATING_TYPES.has(step.type)) {
      ctx.emit({
        kind: "step_end",
        level: "info",
        stepId: step.id,
        stepType: step.type,
        status: "dry",
        message: `dry-run: would ${step.type}`,
      });
      return;
    }

    try {
      await this.execute(step, ctx, timeoutMs);
      ctx.emit({ kind: "step_end", level: "debug", stepId: step.id, stepType: step.type, status: "ok", message: "ok" });
    } catch (e) {
      const err = toAppError(e);
      const policy = step.onError;
      const level: RunEventLevel = policy === "continue" ? "warn" : "error";
      ctx.emit({
        kind: "step_end",
        level,
        stepId: step.id,
        stepType: step.type,
        status: "failed",
        message: err.message,
        data: err.toJSON(),
      });
      if (policy === "continue") return;
      throw err;
    }
  }

  private async execute(step: AnyStep, ctx: RunContext, timeoutMs: number): Promise<void> {
    const ex = this.executor;
    const scope = ctx.scope;
    switch (step.type) {
      case "navigate":
        await ex.navigate(resolveValue(step.url, scope), timeoutMs);
        return;
      case "click":
        await ex.click(step.locator, step.within, timeoutMs);
        return;
      case "fill":
        await ex.fill(step.locator, step.within, resolveValue(step.value, scope), timeoutMs);
        return;
      case "select":
        await ex.select(step.locator, step.within, resolveValue(step.value, scope), timeoutMs);
        return;
      case "check":
        await ex.check(step.locator, step.checked, timeoutMs);
        return;
      case "press":
        await ex.press(step.locator, resolveValue(step.key, scope), timeoutMs);
        return;
      case "wait": {
        const selector: Locator | undefined = step.selector;
        await ex.wait(selector, step.ms, timeoutMs);
        return;
      }
      case "assert":
        await this.executeAssert(step, ctx, timeoutMs);
        return;
      case "setValue": {
        scope.vars[step.name] = resolveValue(step.value, scope);
        return;
      }
      case "log":
        ctx.emit({ kind: "log", level: step.level, stepId: step.id, stepType: "log", message: resolveValue(step.message, scope) });
        return;
      case "group":
        await this.runSteps(step.steps as AnyStep[], ctx);
        return;
      default:
        throw new AppError("E_INTERNAL", `Unhandled step type ${(step as AnyStep).type}`);
    }
  }

  private async executeAssert(
    step: Extract<AnyStep, { type: "assert" }>,
    ctx: RunContext,
    timeoutMs: number,
  ): Promise<void> {
    const ex = this.executor;
    switch (step.kind) {
      case "visible":
        if (!step.locator) throw new AppError("E_SCHEMA_VALIDATION", "assert visible needs a locator");
        await ex.assertVisible(step.locator, timeoutMs);
        return;
      case "hidden":
        if (!step.locator) throw new AppError("E_SCHEMA_VALIDATION", "assert hidden needs a locator");
        await ex.assertHidden(step.locator, timeoutMs);
        return;
      case "text":
        if (!step.locator || step.value === undefined) {
          throw new AppError("E_SCHEMA_VALIDATION", "assert text needs a locator and value");
        }
        await ex.assertText(step.locator, resolveValue(step.value, ctx.scope), timeoutMs);
        return;
      case "url":
        if (step.value === undefined) throw new AppError("E_SCHEMA_VALIDATION", "assert url needs a value");
        await ex.assertUrl(resolveValue(step.value, ctx.scope));
        return;
    }
  }
}
