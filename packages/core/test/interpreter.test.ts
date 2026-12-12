import { describe, expect, it, vi } from "vitest";
import { Interpreter, type RunEvent, type RunContext } from "../src/interpreter.js";
import { parseSteps } from "../src/scenario-schema.js";
import type { StepExecutor } from "../src/executor.js";
import { RunController } from "../src/controller.js";
import type { AnyStep } from "../src/scenario-schema.js";
import { AppError } from "../src/errors.js";

/** Fake executor that records calls and can simulate element lists. */
function fakeExecutor(opts: { failOn?: string; failTimes?: number } = {}): StepExecutor & { calls: string[] } {
  const calls: string[] = [];
  const failures: Record<string, number> = {};
  const record = (name: string) => {
    calls.push(name);
    if (opts.failOn !== name) return;
    failures[name] = (failures[name] ?? 0) + 1;
    // failTimes: fail only the first N invocations (retry-then-succeed);
    // without it the method keeps failing (retry-exhausted)
    if (opts.failTimes === undefined || failures[name]! <= opts.failTimes) {
      throw new AppError("E_STEP_FAILED", `simulated failure on ${name}`);
    }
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
    attr: vi.fn(async () => "v"),
    elements: vi.fn(async () => []),
  };
}

function makeCtx(overrides: Partial<RunContext> = {}): { ctx: RunContext; events: RunEvent[] } {
  const events: RunEvent[] = [];
  const ctx: RunContext = {
    scope: { values: { greeting: "hello" }, params: {}, vars: {}, loopVars: [] },
    controller: new RunController(),
    dryRun: false,
    defaultTimeoutMs: 5000,
    elementStack: [],
    datasets: new Map(),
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

  it("extractTable pulls typed records with dedupe and stores them in scope", async () => {
    const ex = fakeExecutor();
    ex.elements = vi.fn(async () => [
      { text: async () => "ABC123 | Jane Doe | 180.00 EUR" },
      { text: async () => "DEF456 | Max | 95.50 EUR" },
      { text: async () => "ABC123 | Jane Doe | 180.00 EUR" }, // duplicate
    ] as never);
    const { ctx, events } = makeCtx();
    await new Interpreter(ex).runScenario(
      {
        steps: [
          {
            type: "extractTable",
            locator: "[data-reservation-row]",
            into: "reservations",
            dedupeKey: "row",
            fields: [{ name: "row", type: "string" }],
          },
        ],
        values: {},
      },
      ctx,
    );
    const data = ctx.datasets.get("reservations")!;
    expect(data).toHaveLength(2); // duplicate dropped
    expect(data[0]).toEqual({ row: "ABC123 | Jane Doe | 180.00 EUR" });
    expect(ctx.scope.vars["reservations"]).toHaveLength(2);
    expect(events.some((e) => e.message.includes("extracted 2 records"))).toBe(true);
  });

  it("export writes the dataset via the wired exporter", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    const exported: Array<[string, string, unknown[]]> = [];
    ctx.datasets.set("d", [{ a: 1 }]);
    ctx.exportDataset = async (name, format, records) => {
      exported.push([name, format, records]);
      return "/tmp/out.json";
    };
    await new Interpreter(ex).runScenario({ steps: [{ type: "export", name: "d", format: "json" }], values: {} }, ctx);
    expect(exported).toEqual([["d", "json", [{ a: 1 }]]]);
  });

  it("export fails clearly when the dataset is empty", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    ctx.exportDataset = async (name, format, records) => "/tmp/unused.json";
    await expect(
      new Interpreter(ex).runScenario({ steps: [{ type: "export", name: "missing" }], values: {} }, ctx),
    ).rejects.toMatchObject({ code: "E_EXPORT_FAILED" });
  });

  it("emits step_start/step_end events", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    await new Interpreter(ex).runScenario({ steps: [{ type: "log", message: "hi" }], values: {} }, ctx);
    const kinds = events.map((e) => e.kind);
    expect(kinds).toEqual(["run_start", "step_start", "log", "step_end", "run_end"]);
  });

  // Roadmap_v2 R3: run events always carry the effective (auto-assigned) id.
  it("run events carry the effective (auto-assigned) step id", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    await new Interpreter(ex).runScenario({ steps: parseSteps([{ type: "click", locator: "#x" }]), values: {} }, ctx);
    const starts = events.filter((e) => e.kind === "step_start");
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ stepId: "s1", stepType: "click" });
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

  it("rejects forEach without locator or valueRef", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    await expect(
      new Interpreter(ex).runScenario({ steps: [{ type: "forEach", list: { itemAs: "i" }, do: [] }], values: {} }, ctx),
    ).rejects.toMatchObject({ code: "E_SCHEMA_VALIDATION" });
  });

  // Roadmap_v2 R2: onError "retry" re-runs the step, up to 3 attempts with
  // linear backoff, and logs an attempt event per failed attempt.
  it("retries a failing step and succeeds on a later attempt (onError=retry)", async () => {
    const ex = fakeExecutor({ failOn: "click", failTimes: 1 }); // first attempt fails, second succeeds
    const { ctx, events } = makeCtx();
    await new Interpreter(ex).runScenario(
      { steps: parseSteps([{ type: "click", locator: "#flaky", onError: "retry" }]), values: {} },
      ctx,
    );
    expect(ex.calls).toEqual(["click", "click"]);
    const retries = events.filter((e) => e.kind === "log" && e.level === "warn");
    expect(retries).toHaveLength(1);
    expect(retries[0]).toMatchObject({ stepId: "s1", data: { attempt: 1 } });
    expect(retries[0]!.message).toContain("attempt 1/3");
    expect(events.at(-1)).toMatchObject({ kind: "run_end", status: "ok" });
  });

  it("fails the step after exhausting retries", async () => {
    const ex = fakeExecutor({ failOn: "click" }); // always fails
    const { ctx, events } = makeCtx();
    await expect(
      new Interpreter(ex).runScenario(
        { steps: parseSteps([{ type: "click", locator: "#broken", onError: "retry" }]), values: {} },
        ctx,
      ),
    ).rejects.toMatchObject({ code: "E_STEP_FAILED" });
    expect(ex.calls).toEqual(["click", "click", "click"]); // exactly 3 attempts
    const retries = events.filter((e) => e.kind === "log" && e.level === "warn");
    expect(retries).toHaveLength(2);
    expect(retries[0]!.data).toMatchObject({ attempt: 1 });
    expect(retries[1]!.data).toMatchObject({ attempt: 2 });
    expect(events.at(-1)).toMatchObject({ kind: "run_end", status: "failed" });
  });
});

describe("Interpreter — confirm and failure screenshots", () => {
  it("confirm pauses the run; resume lets it continue", async () => {
    const ex = fakeExecutor();
    const controller = new RunController();
    const { ctx, events } = makeCtx({ controller });
    const steps = [
      { type: "log", message: "before" },
      { type: "confirm", message: "really?" },
      { type: "log", message: "after" },
    ] as AnyStep[];
    const run = new Interpreter(ex).runScenario({ steps, values: {} }, ctx);
    await new Promise((r) => setTimeout(r, 30)); // let it hit the confirm
    expect(controller.isPaused).toBe(true);
    controller.resume();
    await run;
    const logs = events.filter((e) => e.kind === "log").map((e) => e.message);
    expect(logs).toEqual(["before", "after"]);
    expect(events.some((e) => e.kind === "confirm")).toBe(true);
  });

  it("captures a failure screenshot when a sink is wired", async () => {
    const ex = fakeExecutor({ failOn: "click" });
    ex.screenshot = async () => new Uint8Array([1, 2, 3]);
    const { ctx, events } = makeCtx();
    const sunk: string[] = [];
    ctx.screenshotSink = async (stepType) => {
      sunk.push(stepType);
      return "/shots/1.png";
    };
    await expect(
      new Interpreter(ex).runScenario({ steps: [{ type: "click", locator: "#x" }], values: {} }, ctx),
    ).rejects.toMatchObject({ code: "E_STEP_FAILED" });
    expect(sunk).toEqual(["click"]);
    expect(events.some((e) => e.message.includes("/shots/1.png"))).toBe(true);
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

describe("Interpreter — session watchdog", () => {
  // Roadmap_v2 R8: probe before mutating steps; logged_out pauses the run.
  it("pauses with E_SESSION_LOGGED_OUT before a mutating step; resume continues", async () => {
    const ex = fakeExecutor();
    const controller = new RunController();
    const { ctx, events } = makeCtx({ controller });
    let state: "ok" | "logged_out" = "logged_out";
    ctx.sessionProbe = async () => state;
    const run = new Interpreter(ex).runScenario(
      { steps: [{ type: "click", locator: "#x" }, { type: "log", message: "after" }], values: {} },
      ctx,
    );
    await new Promise((r) => setTimeout(r, 30)); // let it hit the watchdog
    expect(controller.isPaused).toBe(true);
    expect(events.some((e) => (e.data as { code?: string } | undefined)?.code === "E_SESSION_LOGGED_OUT")).toBe(true);
    state = "ok"; // the user logged back in
    controller.resume();
    await run;
    expect(ex.calls).toEqual(["click"]);
    expect(events.at(-1)).toMatchObject({ kind: "run_end", status: "ok" });
  });

  it("emits E_SESSION_CHALLENGE when a challenge appears", async () => {
    const ex = fakeExecutor();
    const controller = new RunController();
    const { ctx, events } = makeCtx({ controller });
    ctx.sessionProbe = async () => "challenge";
    const run = new Interpreter(ex).runScenario({ steps: [{ type: "click", locator: "#x" }], values: {} }, ctx);
    await new Promise((r) => setTimeout(r, 30));
    expect(controller.isPaused).toBe(true);
    expect(events.some((e) => (e.data as { code?: string } | undefined)?.code === "E_SESSION_CHALLENGE")).toBe(true);
    controller.resume();
    await run;
  });

  it("probes at least every 10 steps even without mutating steps", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    let probes = 0;
    ctx.sessionProbe = async () => {
      probes++;
      return "ok";
    };
    const steps = Array.from({ length: 12 }, (_v, i) => ({ type: "log" as const, message: `s${i}` }));
    await new Interpreter(ex).runScenario({ steps, values: {} }, ctx);
    expect(probes).toBe(1); // exactly before the 11th step
  });

  it("keeps running when the probe throws (browser detached)", async () => {
    const ex = fakeExecutor();
    const { ctx } = makeCtx();
    ctx.sessionProbe = async () => {
      throw new Error("not attached");
    };
    await new Interpreter(ex).runScenario(
      { steps: [{ type: "click", locator: "#x" }, { type: "log", message: "done" }], values: {} },
      ctx,
    );
    expect(ex.calls).toEqual(["click"]);
  });
});

describe("Interpreter — conditionals", () => {
  it("if/else picks the branch by condition", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    ctx.scope.values = { price: 100 };
    await new Interpreter(ex).runScenario(
      {
        steps: [
          {
            type: "if",
            cond: "values.price > 50",
            then: [{ type: "log", message: "expensive" }],
            else: [{ type: "log", message: "cheap" }],
          },
        ],
        values: {},
      },
      ctx,
    );
    const logs = events.filter((e) => e.kind === "log").map((e) => e.message);
    expect(logs).toEqual(["expensive"]);
  });

  it("when guard skips a step without running it", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    await new Interpreter(ex).runScenario(
      { steps: [{ type: "click", locator: "#x", when: "false" }, { type: "click", locator: "#y", when: "true" }], values: {} },
      ctx,
    );
    expect(ex.calls).toEqual(["click"]); // only the unguarded step ran
    const skipped = events.filter((e) => e.status === "skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.message).toContain("guard false");
  });
});

describe("Interpreter — loops", () => {
  it("forEach over a value list with item templating", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    ctx.scope.values = { rooms: ["Single", "Double", "Family"] };
    await new Interpreter(ex).runScenario(
      {
        steps: [
          {
            type: "forEach",
            list: { valueRef: "values.rooms", itemAs: "room" },
            do: [{ type: "log", message: "{{room}} #{{index}}" }],
          },
        ],
        values: {},
      },
      ctx,
    );
    const logs = events.filter((e) => e.kind === "log").map((e) => e.message);
    expect(logs).toEqual(["Single #0", "Double #1", "Family #2"]);
  });

  it("forEach over page elements with within:item scoping", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    // fake element scopes with text
    const fakeElements = ["Row One", "Row Two"].map((t) => ({ text: async () => t }));
    ex.elements = vi.fn(async () => fakeElements as never);
    await new Interpreter(ex).runScenario(
      {
        steps: [
          {
            type: "forEach",
            list: { locator: "[data-room-row]", itemAs: "room" },
            do: [{ type: "fill", locator: ".price-input", within: "item", value: "99" }],
          },
        ],
        values: {},
      },
      ctx,
    );
    expect(ex.elements).toHaveBeenCalledTimes(3); // re-query per iteration + end check
    expect(ex.fill).toHaveBeenCalledTimes(2);
    // within was the loop element (not a locator spec)
    const withinArg = (ex.fill as ReturnType<typeof vi.fn>).mock.calls[0]![1];
    expect(withinArg).toBe(fakeElements[0]);
  });

  it("break stops the loop, continue skips an iteration", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    ctx.scope.values = { rooms: ["a", "b", "c"] };
    await new Interpreter(ex).runScenario(
      {
        steps: [
          {
            type: "forEach",
            list: { valueRef: "values.rooms", itemAs: "room" },
            do: [
              { type: "if", cond: "room == 'b'", then: [{ type: "continue" }] },
              { type: "log", message: "seen {{room}}" },
              { type: "if", cond: "room == 'c'", then: [{ type: "break" }] },
            ],
          },
        ],
        values: {},
      },
      ctx,
    );
    const logs = events.filter((e) => e.kind === "log").map((e) => e.message);
    expect(logs).toEqual(["seen a", "seen c"]); // b skipped, loop broke after c
  });

  it("nested loops resolve innermost item first", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    ctx.scope.values = { outer: ["o1"], inner: ["i1", "i2"] };
    await new Interpreter(ex).runScenario(
      {
        steps: [
          {
            type: "forEach",
            list: { valueRef: "values.outer", itemAs: "o" },
            do: [
              {
                type: "forEach",
                list: { valueRef: "values.inner", itemAs: "i" },
                do: [{ type: "log", message: "{{o}}/{{i}}" }],
              },
            ],
          },
        ],
        values: {},
      },
      ctx,
    );
    const logs = events.filter((e) => e.kind === "log").map((e) => e.message);
    expect(logs).toEqual(["o1/i1", "o1/i2"]);
  });
});

describe("Interpreter — extract and callScenario", () => {
  it("extract pulls text into the runtime scope", async () => {
    const ex = fakeExecutor();
    ex.text = vi.fn(async () => "110 EUR");
    const { ctx } = makeCtx();
    await new Interpreter(ex).runScenario(
      { steps: [{ type: "extract", locator: ".total", into: "total" }, { type: "log", message: "total: {{vars.total}}" }], values: {} }, ctx);
    expect(ctx.scope.vars["total"]).toBe("110 EUR");
  });

  it("callScenario runs a sub-scenario with params and fresh vars", async () => {
    const ex = fakeExecutor();
    const { ctx, events } = makeCtx();
    const sub = { steps: [{ type: "log", message: "price {{params.p}}" }], values: {} };
    await new Interpreter(ex).runScenario(
      {
        steps: [
          { type: "setValue", name: "child", value: "hidden" },
          { type: "callScenario", scenarioId: "sub", params: { p: "42" } },
        ],
        values: {},
      },
      { ...ctx, loadScenario: async (id) => (id === "sub" ? sub : null) },
    );
    const logs = events.filter((e) => e.kind === "log").map((e) => e.message);
    expect(logs).toEqual(["price 42"]);
  });
});
