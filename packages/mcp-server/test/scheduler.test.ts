import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Scheduler } from "../src/scheduler.js";
import { RunManager } from "../src/run-manager.js";
import type { CdpBrowserProvider } from "@abm/browser";
import type { Config, Logger, StepExecutor } from "@abm/core";
import { Database, DatasetRepo, RunRepo, ScenarioRepo, ScheduleRepo } from "@abm/storage";

let dir: string;
let db: Database;
let repos: { scenarios: ScenarioRepo; runs: RunRepo; datasets: DatasetRepo; schedules: ScheduleRepo };

const fakeLogger = { child: () => fakeLogger, info: () => {}, error: () => {}, warn: () => {}, debug: () => {} } as unknown as Logger;
const fakeConfig = { stepTimeoutMs: 5000, stepDelayMs: 0, exportDir: "" } as unknown as Config;

function fakeExecutor(): StepExecutor {
  return {
    navigate: async () => {},
    click: async () => {},
    fill: async () => {},
    select: async () => {},
    check: async () => {},
    press: async () => {},
    wait: async () => {},
    assertVisible: async () => {},
    assertHidden: async () => {},
    assertText: async () => {},
    assertUrl: async () => {},
    text: async () => "",
    attr: async () => "",
    elements: async () => [],
  };
}

const fakeProvider = {
  getPage: async () => ({}) as never,
  isAttached: () => true,
} as unknown as CdpBrowserProvider;

const scenario = { id: "sched-scenario", name: "Scheduled", steps: [{ type: "log", message: "hi" }], values: {} };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "abm-sched-"));
  db = new Database(join(dir, "test.db"));
  repos = { scenarios: new ScenarioRepo(db), runs: new RunRepo(db), datasets: new DatasetRepo(db), schedules: new ScheduleRepo(db) };
  repos.scenarios.upsert({ ...scenario, description: "", schemaVersion: 1, tags: [] });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Scheduler.isDue", () => {
  const now = new Date("2026-12-12T10:00:00");

  it("interval schedules fire when the elapsed time passed (immediately when never run)", () => {
    const scheduler = new Scheduler({ schedules: repos.schedules, runManager: null as never, config: fakeConfig, log: fakeLogger });
    expect(scheduler.isDue({ dailyTime: null, intervalMinutes: 30, lastRunAt: null }, now)).toBe(true);
    expect(scheduler.isDue({ dailyTime: null, intervalMinutes: 30, lastRunAt: "2026-12-12T09:40:00" }, now)).toBe(false); // 20 min < 30
    expect(scheduler.isDue({ dailyTime: null, intervalMinutes: 30, lastRunAt: "2026-12-12T09:00:00" }, now)).toBe(true); // 60 min >= 30
  });

  it("daily schedules fire once per day after HH:MM", () => {
    const scheduler = new Scheduler({ schedules: repos.schedules, runManager: null as never, config: fakeConfig, log: fakeLogger });
    expect(scheduler.isDue({ dailyTime: "09:00", intervalMinutes: null, lastRunAt: null }, now)).toBe(true); // 10:00 >= 09:00, not yet run today
    expect(scheduler.isDue({ dailyTime: "11:00", intervalMinutes: null, lastRunAt: null }, now)).toBe(false); // not time yet
    // already ran today after 09:00
    expect(scheduler.isDue({ dailyTime: "09:00", intervalMinutes: null, lastRunAt: "2026-12-12T09:30:00" }, now)).toBe(false);
    // ran yesterday: due again
    expect(scheduler.isDue({ dailyTime: "09:00", intervalMinutes: null, lastRunAt: "2026-12-11T09:30:00" }, now)).toBe(true);
  });
});

describe("Scheduler.tick", () => {
  it("starts due enabled schedules through the RunManager", async () => {
    repos.schedules.upsert({ scenarioId: "sched-scenario", intervalMinutes: 60 });
    const runManager = new RunManager({ ...repos, provider: fakeProvider, config: { ...fakeConfig, exportDir: join(dir, "ex") }, log: fakeLogger, executorFactory: () => fakeExecutor() });
    const scheduler = new Scheduler({ schedules: repos.schedules, runManager, config: fakeConfig, log: fakeLogger, tickMs: 10_000 });

    const started = await scheduler.tick();
    expect(started).toBe(1);
    const runId = runManager.lastRunId!;
    expect(runId).toBeTruthy();
    await runManager.waitFor(runId, 5000);
    expect(runManager.status(runId)!.status).toBe("ok");
    // lastRunAt recorded so the next tick doesn't re-fire immediately
    const [schedule] = repos.schedules.list();
    expect(schedule.lastRunAt).toBeTruthy();
    expect(await scheduler.tick()).toBe(0); // not due again yet
  });

  it("skips disabled schedules; foreign key prevents schedules for missing scenarios", async () => {
    repos.schedules.upsert({ scenarioId: "sched-scenario", intervalMinutes: 60, enabled: false });
    expect(() => repos.schedules.upsert({ scenarioId: "missing-scenario", dailyTime: "00:00" })).toThrow();
    const runManager = new RunManager({ ...repos, provider: fakeProvider, config: fakeConfig, log: fakeLogger, executorFactory: () => fakeExecutor() });
    const scheduler = new Scheduler({ schedules: repos.schedules, runManager, config: fakeConfig, log: fakeLogger });
    expect(await scheduler.tick()).toBe(0);
    expect(runManager.isRunning()).toBe(false);
  });
});
