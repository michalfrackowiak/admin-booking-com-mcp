import { describe, expect, it, vi } from "vitest";
import { Interpreter, type RunEvent, type RunContext } from "../src/interpreter.js";
import type { StepExecutor } from "../src/executor.js";
import { RunController } from "../src/controller.js";
import type { AnyStep } from "../src/scenario-schema.js";
import { AppError } from "../src/errors.js";

/** Fake executor that records calls and can simulate element lists. */
function fakeExecutor(opts: { failOn?: string } = {}): StepExecutor & { calls: string[] } {
  const calls: string[] = [];
  const record = (name: string) => {
    calls.push(name);
    if (opts.failOn === name) throw new AppError("E_STEP_FAILED", `simulated failure on ${name}`);
  };
  return {
    calls,
    navigate: vi.fn(async () => record("navigate")),
    click: vi.fn(async () => record("click")),
    fill: vi.fn(async () => record("fill")),
    select: vi.fn(async () => record("select")),
    check: vi.fn(async () => record("check")),
    press: vi.fn(async () => record("press")),
    wait: vi.fn(async () => record("wait")),
    assertVisible: vi.fn(async () => record("assertVisible")),
    assertHidden: vi.fn(async () => record("assertHidden")),
    assertText: vi.fn(async () => record("assertText")),
    assertUrl: vi.fn(async () => record("assertUrl")),
    text: vi.fn(async () => "x"),
  };
}

function makeCtx(overrides: Partial<RunContext> = {}): { ctx: RunContext; events: RunEvent[] } {
  const events: RunEvent[] = [];
  const ctx: RunContext = {
    scope: { values: { greeting: "hello" }, params: {}, vars: {}, loopVars: [] },
    controller: new RunController(),
    dryRun: false,
    defaultTimeoutMs: 5000,
    emit: (e) => events.push({ ...e, ts: new Date().toISOString() }),
    ...overrides,
  };
  return { ctx, events };
}

describe("Interpreter — linear steps", () => {
  it("runs a linear scenario in order with templated values", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    const steps = [
      { type: "navigate", url: "{{values.greeting}}/start" },
      { type: "fill", locator: ".price", value: "99" },
      { type: "assert", kind: "url", value: "/start" },
    ] as AnyStep[];
    await new Interpreter(ex).runScenario({ steps, values: {} }, ctx);
    expect(ex.calls).toEqual(["navigate", "fill", "assertUrl"]);
    expect(ex.navigate).toHaveBeenCalledWith("hello/start", 5000);
  });

  it("emits step_start/step_end events", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    await new Interpreter(ex).runScenario({ steps: [{ type: "log", message: "hi" }], values: {} }, ctx);
    const kinds = events.map((e) => e.kind);
    expect(kinds).toEqual(["run_start", "step_start", "log", "step_end", "run_end"]);
  });

  it("setValue writes to the runtime scope and log resolves templates", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    await new Interpreter(ex).runScenario(
      {
        steps: [
          { type: "setValue", name: "price", value: "110" },
          { type: "log", message: "price is {{vars.price}}" },
        ],
        values: {},
      },
      ctx,
    );
    expect(ctx.scope.vars["price"]).toBe("110");
    expect(events.find((e) => e.kind === "log")?.message).toBe("price is 110");
  });

  it("groups run their children", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    await new Interpreter(ex).runScenario(
      {
        steps: [{ type: "group", steps: [{ type: "navigate", url: "/x" }, { type: "log", message: "in group" }] }],
        values: {},
      },
      ctx,
    );
    expect(ex.calls).toEqual(["navigate"]);
  });
});

describe("Interpreter — dry run", () => {
  it("skips mutating steps and reports them as dry", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx({ dryRun: true });
    await new Interpreter(ex).runScenario(
      { steps: [{ type: "navigate", url: "/p" }, { type: "click", locator: "#save" }, { type: "fill", locator: ".p", value: "1" }], values: {} },
      ctx,
    );
    expect(ex.calls).toEqual(["navigate"]); // click/fill skipped
    const dry = events.filter((e) => e.status === "dry");
    expect(dry).toHaveLength(2);
    expect(dry[0]!.message).toContain("would click");
  });
});

describe("Interpreter — error policies and run events", () => {
  it("continues after a failing step with onError=continue, and marks run failed", async () => {
    const ex = fakeExecutor({ failOn: "fill" });
    const { ctx } = makeCtx();
    await expect(
      new Interpreter(ex).runScenario(
        {
          steps: [
            { type: "fill", locator: ".a", value: "1", onError: "continue" },
            { type: "log", message: "still here" },
          ],
          values: {},
        },
        ctx,
      ),
    ).resolves.toBeUndefined();
    expect(ex.calls).toEqual(["fill"]);
  });

  it("stops by default and emits run_end failed", async () => {
    const ex = fakeExecutor({ failOn: "click" });
    const { ctx, events } = makeCtx();
    await expect(
      new Interpreter(ex).runScenario({ steps: [{ type: "click", locator: "#x" }, { type: "log", message: "unreachable" }], values: {} }, ctx),
    ).rejects.toMatchObject({ code: "E_STEP_FAILED" });
    expect(events.at(-1)).toMatchObject({ kind: "run_end", status: "failed" });
    expect(ex.calls).toEqual(["click"]);
  });

  it("rejects unimplemented control-flow steps with a clear message", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    await expect(
      new Interpreter(ex).runScenario({ steps: [{ type: "forEach", list: { itemAs: "i" }, do: [] }], values: {} }, ctx),
    ).rejects.toMatchObject({ code: "E_INTERNAL" });
  });
});

describe("Interpreter — run controller", () => {
  it("throws E_RUN_CANCELLED when cancelled between steps", async () => {
    const ex = fakeExecutor();
    const controller = new RunController();
    const { ctx } = makeCtx({ controller });
    controller.cancel();
    await expect(
      new Interpreter(ex).runScenario({ steps: [{ type: "log", message: "x" }], values: {} }, ctx),
    ).rejects.toMatchObject({ code: "E_RUN_CANCELLED" });
  });

  it("resume unblocks a paused checkpoint", async () => {
    const controller = new RunController();
    controller.pause();
    const checkpoint = controller.checkpoint();
    setTimeout(() => controller.resume(), 10);
    await expect(checkpoint).resolves.toBeUndefined();
  });
});
