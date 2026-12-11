import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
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

function fakeProvider(executor: StepExecutor): CdpBrowserProvider {
  return {
    getPage: async () => ({}) as never,
    isAttached: () => true,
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
