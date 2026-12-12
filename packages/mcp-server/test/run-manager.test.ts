import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, existsSync, rmSync, mkdirSync, writeFileSync, utimesSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager, exportFileName } from "../src/run-manager.js";
import type { CdpBrowserProvider } from "@abm/browser";
import { AppError, type Config, type Logger, type StepExecutor } from "@abm/core";
import { Database, DatasetRepo, RunRepo, ScenarioRepo } from "@abm/storage";

let dir: string;
let db: Database;
let repos: { scenarios: ScenarioRepo; runs: RunRepo; datasets: DatasetRepo };
let exportDir: string;

const fakeLogger = { child: () => fakeLogger, info: () => {}, error: () => {}, warn: () => {}, debug: () => {} } as unknown as Logger;
const fakeConfig = { stepTimeoutMs: 5000, stepDelayMs: 0, exportDir: "" } as unknown as Config;

function fakeProvider(executor: StepExecutor, sessionState?: () => Promise<{ state: string }>): CdpBrowserProvider {
  return {
    getPage: async () => ({}) as never,
    isAttached: () => true,
    ...(sessionState ? { sessionState } : {}),
  } as unknown as CdpBrowserProvider;
}

function fakeExecutor(): StepExecutor & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    navigate: async (url) => {
      calls.push(`navigate:${url}`);
    },
    click: async () => void calls.push("click"),
    fill: async () => void calls.push("fill"),
    select: async () => void calls.push("select"),
    check: async () => void calls.push("check"),
    press: async () => void calls.push("press"),
    wait: async () => void calls.push("wait"),
    assertVisible: async () => void calls.push("assertVisible"),
    assertHidden: async () => void calls.push("assertHidden"),
    assertText: async () => void calls.push("assertText"),
    assertUrl: async () => void calls.push("assertUrl"),
    text: async () => "t",
    attr: async () => "a",
    elements: async () => [],
  };
}

const scenario = {
  id: "test-run",
  name: "Test run",
  steps: [
    { type: "navigate", url: "{{values.base}}/start" },
    { type: "click", locator: "#save" },
  ],
  values: { base: "https://mock.test" },
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "abm-runmgr-"));
  exportDir = join(dir, "exports");
  db = new Database(join(dir, "test.db"));
  repos = { scenarios: new ScenarioRepo(db), runs: new RunRepo(db), datasets: new DatasetRepo(db) };
  repos.scenarios.upsert({ ...scenario, description: "", schemaVersion: 1, tags: [] });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("RunManager", () => {
  it("runs a scenario end-to-end against storage and reports a summary", async () => {
    const ex = fakeExecutor();
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const summary = await mgr.run("test-run");
    expect(summary.status).toBe("ok");
    expect(ex.calls[0]).toBe("navigate:https://mock.test/start");
    const run = repos.runs.get(summary.runId)!;
    expect(run.status).toBe("ok");
    expect(run.finishedAt).not.toBeNull();
  });

  it("supports dry-run and records events", async () => {
    const ex = fakeExecutor();
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const summary = await mgr.run("test-run", { dryRun: true });
    expect(ex.calls).toEqual(["navigate:https://mock.test/start"]); // click skipped
    const events = mgr.events(summary.runId);
    expect(events.some((e) => e.status === "dry")).toBe(true);
  });

  it("reports failed runs with error and failed status", async () => {
    const ex = fakeExecutor();
    ex.click = async () => {
      throw new AppError("E_LOCATOR_NOT_FOUND", "no match");
    };
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const summary = await mgr.run("test-run");
    expect(summary.status).toBe("failed");
    expect(summary.error).toContain("no match");
    expect(repos.runs.get(summary.runId)!.status).toBe("failed");
  });

  it("rejects a second concurrent run with E_RUN_CONFLICT", async () => {
    const ex = fakeExecutor();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    ex.navigate = async () => {
      await gate;
    };
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const first = mgr.run("test-run");
    await new Promise((r) => setTimeout(r, 50));
    await expect(mgr.run("test-run")).rejects.toMatchObject({ code: "E_RUN_CONFLICT" });
    release();
    await first;
  });

  // Roadmap_v2 R7: async starts and wait.
  it("start() returns {runId} immediately and completes in the background", async () => {
    const ex = fakeExecutor();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    ex.click = async () => {
      await gate;
    };
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const { runId } = mgr.start("test-run");
    expect(mgr.status(runId)!.status).toBe("running");
    release();
    await expect(mgr.waitFor(runId, 5000)).resolves.toMatchObject({ runId, status: "ok", timedOut: false });
  });

  it("waitFor times out (timedOut:true) while the run keeps going", async () => {
    const ex = fakeExecutor();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    ex.click = async () => {
      await gate;
    };
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const { runId } = mgr.start("test-run");
    await expect(mgr.waitFor(runId, 100)).resolves.toMatchObject({ runId, timedOut: true });
    release();
  });

  it("start() rejects synchronously when another run is active", async () => {
    const ex = fakeExecutor();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    ex.navigate = async () => {
      await gate;
    };
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const { runId } = mgr.start("test-run");
    expect(() => mgr.start("test-run")).toThrow(/Another run is active/);
    release();
    await mgr.waitFor(runId, 5000);
  });

  // Roadmap_v2 R8: session watchdog pauses the run and emits the event;
  // resume after the user logs back in lets it finish.
  it("pauses with E_SESSION_LOGGED_OUT when the session drops; resume continues", async () => {
    const ex = fakeExecutor();
    let state = "logged_out";
    const mgr = new RunManager({
      ...repos,
      provider: fakeProvider(ex, async () => ({ state })),
      config: { ...fakeConfig, exportDir },
      log: fakeLogger,
      executorFactory: () => ex,
    });
    const runPromise = mgr.run("test-run"); // navigate (no probe) → click (mutating → probe)
    await new Promise((r) => setTimeout(r, 50));
    expect(mgr.isRunning()).toBe(true); // still running, but blocked on the watchdog
    state = "authenticated"; // the user logged back in
    mgr.resume();
    const summary = await runPromise;
    expect(summary.status).toBe("ok");
    const events = mgr.events(summary.runId);
    expect(events.some((e) => (e.data as { code?: string } | undefined)?.code === "E_SESSION_LOGGED_OUT")).toBe(true);
  });

  it("does not probe when the provider cannot report session state", async () => {
    const ex = fakeExecutor();
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const summary = await mgr.run("test-run");
    expect(summary.status).toBe("ok"); // no sessionProbe wired — no crash
  });

  it("exports datasets through the wired exporter and persists them", async () => {
    const ex = fakeExecutor();
    ex.elements = async () => [{ text: async () => "ABC123 | 180.00 EUR" } as never];
    const scenarioWithExport = {
      ...scenario,
      steps: [
        {
          type: "extractTable",
          locator: "[data-reservation-row]",
          into: "reservations",
          dedupeKey: "row",
          fields: [{ name: "row", type: "string" }],
        },
        { type: "export", name: "reservations", format: "json" as const },
      ],
    };
    repos.scenarios.upsert({ ...scenarioWithExport, description: "", schemaVersion: 1, tags: [] });
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const summary = await mgr.run("test-run");
    expect(summary.status).toBe("ok");
    expect(summary.datasets).toEqual({ reservations: 1 });
    expect(existsSync(join(exportDir, "reservations"))).toBe(false); // file name has timestamp
    const files = (await import("node:fs")).readdirSync(exportDir);
    expect(files[0]).toMatch(/^reservations-.*\.json$/);
    expect(repos.datasets.latest("reservations")!.records).toHaveLength(1);
  });
});

describe("exportFileName", () => {
  it("embeds a sortable timestamp", () => {
    const name = exportFileName("reservations", "xlsx", new Date("2026-12-11T22:00:00Z"));
    expect(name).toMatch(/^reservations-2026-12-11T22-00-00\.xlsx$/);
  });
});

// Roadmap_v2 R5: one-off maintenance on server start — purge old runs and
// prune the failure-screenshot dir to the newest maxScreenshots files.
describe("RunManager.maintain", () => {
  it("purges runs older than retentionDays", async () => {
    const ex = fakeExecutor();
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir }, log: fakeLogger, executorFactory: () => ex });
    const keep = mgr.run("test-run");
    await keep;
    const stale = repos.runs.start("test-run", {}, false);
    db.db.prepare("UPDATE runs SET started_at = ? WHERE id = ?").run(new Date(Date.now() - 40 * 86_400_000).toISOString(), stale);

    mgr.maintain();
    expect(repos.runs.get(stale)).toBeNull();
    expect(repos.runs.list("test-run")).toHaveLength(1);
  });

  it("prunes screenshots beyond maxScreenshots (newest kept)", () => {
    const shots = join(exportDir, "screenshots", "run-x");
    mkdirSync(shots, { recursive: true });
    for (let i = 0; i < 5; i++) {
      const f = join(shots, `${i}.png`);
      writeFileSync(f, "png");
      utimesSync(f, new Date(Date.now() - i * 60_000), new Date(Date.now() - i * 60_000)); // 0.png newest
    }
    const ex = fakeExecutor();
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir, maxScreenshots: 3 }, log: fakeLogger, executorFactory: () => ex });
    mgr.maintain();
    const left = readdirSync(shots);
    expect(left).toHaveLength(3);
    expect(left).toContain("0.png"); // newest kept
    expect(left).not.toContain("4.png"); // oldest pruned
  });

  it("keeps everything when retention is 0 (keep-all)", async () => {
    const ex = fakeExecutor();
    const mgr = new RunManager({ ...repos, provider: fakeProvider(ex), config: { ...fakeConfig, exportDir, retentionDays: 0, maxScreenshots: 0 }, log: fakeLogger, executorFactory: () => ex });
    const stale = repos.runs.start("test-run", {}, false);
    db.db.prepare("UPDATE runs SET started_at = ? WHERE id = ?").run(new Date(Date.now() - 400 * 86_400_000).toISOString(), stale);
    mgr.maintain();
    expect(repos.runs.get(stale)).not.toBeNull();
  });
});
