import { AppError, toAppError } from "./errors.js";
import type { AnyStep, Locator } from "./scenario-schema.js";
import { resolveValue, type Scope } from "./scope.js";
import { evaluateCondition, evaluateExpression } from "./expressions.js";
import type { RunController } from "./controller.js";
import type { LoopElement, StepExecutor } from "./executor.js";

export type RunEventLevel = "debug" | "info" | "warn" | "error";

export interface RunEvent {
  ts: string;
  level: RunEventLevel;
  stepId?: string;
  stepType?: AnyStep["type"];
  kind: "step_start" | "step_end" | "log" | "run_start" | "run_end" | "confirm";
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
  /** Current forEach element stack; `within: "item"` uses the innermost. */
  elementStack: LoopElement[];
  /** Wired by the caller to support confirm steps (Phase 9 UI). */
  onConfirm?: (message: string) => Promise<void>;
  /** Wired by the caller to support callScenario (storage lookup). */
  loadScenario?: (id: string) => Promise<{ steps: AnyStep[]; values: Record<string, unknown> } | null>;
}

class BreakSignal {}
class ContinueSignal {}

/** Step types the interpreter handles (export/confirm mature in later phases). */
const HANDLED_TYPES = new Set([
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
  "if",
  "forEach",
  "callScenario",
  "extract",
  "break",
  "continue",
]);

/** Steps that mutate extranet state — skipped (reported) in dry-run mode. */
const MUTATING_TYPES = new Set(["click", "fill", "select", "check", "press"]);

/**
 * The scenario interpreter: linear steps, values/templating, conditionals
 * (if/else, `when` guards) and loops (forEach over locators or value lists,
 * break/continue, nested), plus scenario calls.
 */
export class Interpreter {
  constructor(private readonly executor: StepExecutor) {}

  async runScenario(scenario: { steps: AnyStep[]; values: Record<string, unknown> }, ctx: RunContext): Promise<void> {
    ctx.emit({ kind: "run_start", level: "info", message: "run started", data: { dryRun: ctx.dryRun } });
    try {
      await this.runSteps(scenario.steps, ctx);
      ctx.emit({ kind: "run_end", level: "info", status: "ok", message: "run finished" });
    } catch (e) {
      if (e instanceof BreakSignal || e instanceof ContinueSignal) {
        // stray break/continue outside any loop: treat as step error
        throw new AppError("E_INTERNAL", "break/continue outside of a loop");
      }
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
      if (!HANDLED_TYPES.has(step.type)) {
        throw new AppError("E_INTERNAL", `Step type "${step.type}" is not implemented yet (later roadmap phase)`, {
          stepId: step.id,
        });
      }
      await this.runStep(step, ctx);
    }
  }

  private async runStep(step: AnyStep, ctx: RunContext): Promise<void> {
    const timeoutMs = step.timeoutMs ?? ctx.defaultTimeoutMs;

    // `when` guard: skip silently when falsy
    if (step.when) {
      if (!evaluateCondition(step.when, ctx.scope)) {
        ctx.emit({
          kind: "step_end",
          level: "debug",
          stepId: step.id,
          stepType: step.type,
          status: "skipped",
          message: `guard false: ${step.when}`,
        });
        return;
      }
    }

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
      if (e instanceof BreakSignal || e instanceof ContinueSignal) throw e;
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
        await ex.click(step.locator, this.root(step.within, ctx), timeoutMs);
        return;
      case "fill":
        await ex.fill(step.locator, this.root(step.within, ctx), resolveValue(step.value, scope), timeoutMs);
        return;
      case "select":
        await ex.select(step.locator, this.root(step.within, ctx), resolveValue(step.value, scope), timeoutMs);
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
      case "extract":
        await this.executeExtract(step, ctx, timeoutMs);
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
      case "if":
        if (evaluateCondition(step.cond, scope)) {
          await this.runSteps(step.then as AnyStep[], ctx);
        } else if (step.else) {
          await this.runSteps(step.else as AnyStep[], ctx);
        }
        return;
      case "forEach":
        await this.runForEach(step, ctx, timeoutMs);
        return;
      case "callScenario":
        await this.runCallScenario(step, ctx, timeoutMs);
        return;
      case "break":
        throw new BreakSignal();
      case "continue":
        throw new ContinueSignal();
      default:
        throw new AppError("E_INTERNAL", `Unhandled step type ${(step as AnyStep).type}`);
    }
  }

  /** Resolve the `within` root: the sentinel "item" is the innermost loop element. */
  private root(within: Locator | LoopElement | undefined, ctx: RunContext): Locator | LoopElement | undefined {
    if (within === "item") {
      const el = ctx.elementStack[ctx.elementStack.length - 1];
      if (!el) throw new AppError("E_INTERNAL", 'within: "item" used outside a forEach loop');
      return el;
    }
    return within;
  }

  private async runForEach(step: Extract<AnyStep, { type: "forEach" }>, ctx: RunContext, timeoutMs: number): Promise<void> {
    const { locator, valueRef, itemAs } = step.list;
    const max = step.maxIterations ?? Number.POSITIVE_INFINITY;

    if (locator) {
      const elements = await this.executor.elements(locator, timeoutMs);
      const n = Math.min(elements.length, max);
      for (let i = 0; i < n; i++) {
        await ctx.controller.checkpoint();
        const text = await elements[i]!.text();
        try {
          ctx.scope.loopVars.push({ [itemAs]: { index: i, text }, index: i });
          ctx.elementStack.push(elements[i]!);
          await this.runSteps(step.do as AnyStep[], ctx);
        } catch (e) {
          if (e instanceof BreakSignal) break;
          if (e instanceof ContinueSignal) continue;
          throw e;
        } finally {
          ctx.elementStack.pop();
          ctx.scope.loopVars.pop();
        }
      }
      return;
    }

    if (valueRef) {
      const list = this.valueList(valueRef, ctx);
      const n = Math.min(list.length, max);
      for (let i = 0; i < n; i++) {
        await ctx.controller.checkpoint();
        try {
          ctx.scope.loopVars.push({ [itemAs]: list[i], index: i });
          await this.runSteps(step.do as AnyStep[], ctx);
        } catch (e) {
          if (e instanceof BreakSignal) break;
          if (e instanceof ContinueSignal) continue;
          throw e;
        } finally {
          ctx.scope.loopVars.pop();
        }
      }
      return;
    }

    throw new AppError("E_SCHEMA_VALIDATION", "forEach needs list.locator or list.valueRef");
  }

  private valueList(valueRef: string, ctx: RunContext): unknown[] {
    const value = evaluateExpression(valueRef, ctx.scope);
    if (!Array.isArray(value)) {
      throw new AppError("E_EXPRESSION", `forEach valueRef "${valueRef}" is not a list`, { valueRef });
    }
    return value;
  }

  private async runCallScenario(step: Extract<AnyStep, { type: "callScenario" }>, ctx: RunContext, timeoutMs: number): Promise<void> {
    if (!ctx.loadScenario) {
      throw new AppError("E_INTERNAL", "callScenario is not available (no scenario loader wired)");
    }
    const sub = await ctx.loadScenario(step.scenarioId);
    if (!sub) throw new AppError("E_STORAGE", `Scenario not found: ${step.scenarioId}`);
    const params = (step.params ? resolveValue(step.params, ctx.scope) : {}) as Record<string, unknown>;
    // sub-run: params override, vars and loop vars start fresh, values inherited
    const subCtx: RunContext = {
      ...ctx,
      scope: { values: ctx.scope.values, params, vars: {}, loopVars: [] },
      elementStack: [],
    };
    await this.runSteps(sub.steps, subCtx);
  }

  private async executeExtract(
    step: Extract<AnyStep, { type: "extract" }>,
    ctx: RunContext,
    timeoutMs: number,
  ): Promise<void> {
    if (!step.locator) throw new AppError("E_SCHEMA_VALIDATION", "extract needs a locator");
    const root = this.root(step.within, ctx);
    const attrName = step.attr ?? "text";
    let value: string | null;
    if (attrName === "text") {
      value = await this.executor.text(step.locator, root, timeoutMs);
    } else {
      value = await this.executor.attr(step.locator, root, attrName, timeoutMs);
    }
    ctx.scope.vars[step.into] = value;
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
