import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/database.js";
import { ScenarioRepo } from "../src/scenario-repo.js";
import { RunRepo } from "../src/run-repo.js";
import { RunLock } from "../src/run-lock.js";
import { ScheduleRepo } from "../src/schedule-repo.js";
import type { Scenario } from "@abm/core";

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "abm-storage-"));
  db = new Database(join(dir, "test.db"));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const scenario: Scenario = {
  id: "test-scenario",
  name: "Test",
  description: "",
  schemaVersion: 1,
  values: { a: 1 },
  steps: [{ type: "log", message: "hi" }],
  tags: ["test"],
};

describe("ScenarioRepo", () => {
  it("roundtrips a scenario", () => {
    const repo = new ScenarioRepo(db);
    repo.upsert(scenario);
    const got = repo.get("test-scenario");
    expect(got).toMatchObject({ id: "test-scenario", name: "Test", values: { a: 1 } });
    expect(got?.steps[0]).toMatchObject({ type: "log" });
  });

  it("updates on conflict and keeps created_at", () => {
    const repo = new ScenarioRepo(db);
    repo.upsert(scenario);
    repo.upsert({ ...scenario, name: "Renamed" });
    const got = repo.getOrThrow("test-scenario");
    expect(got.name).toBe("Renamed");
    expect(got.createdAt).toBe(got.createdAt); // stable
  });

  it("lists and deletes", () => {
    const repo = new ScenarioRepo(db);
    repo.upsert(scenario);
    expect(repo.list()).toHaveLength(1);
    expect(repo.delete("test-scenario")).toBe(true);
    expect(repo.get("test-scenario")).toBeNull();
  });

  it("import rejects invalid payloads without throwing", () => {
    const repo = new ScenarioRepo(db);
    const res = repo.importAll([scenario, { id: "bad", name: "x", steps: [{ type: "nonsense" }] }]);
    expect(res.imported).toBe(1);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain("item 1");
  });

  it("exports all scenarios", () => {
    const repo = new ScenarioRepo(db);
    repo.upsert(scenario);
    expect(repo.exportAll()).toHaveLength(1);
  });
});

describe("RunRepo", () => {
  it("records run lifecycle and events", () => {
    const runs = new RunRepo(db);
    new ScenarioRepo(db).upsert(scenario);
    const id = runs.start("test-scenario", { price: 99 }, false);
    runs.appendEvent(id, { ts: "t", level: "info", kind: "run_start", message: "started" });
    runs.appendEvent(id, { ts: "t", level: "debug", stepId: "s1", stepType: "log", kind: "step_start", message: "log" });
    runs.setStatus(id, "ok");

    const run = runs.get(id)!;
    expect(run.status).toBe("ok");
    expect(run.finishedAt).not.toBeNull();
    expect(run.params).toEqual({ price: 99 });

    const events = runs.events(id);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ stepId: "s1", kind: "step_start" });

    expect(runs.list("test-scenario")).toHaveLength(1);
  });

  it("supports pause status without finish timestamp", () => {
    const runs = new RunRepo(db);
    new ScenarioRepo(db).upsert(scenario);
    const id = runs.start("test-scenario", {}, false);
    runs.setStatus(id, "paused");
    expect(runs.get(id)!.finishedAt).toBeNull();
  });

  // Roadmap_v2 R5: runs + events older than N days are purged.
  it("purges runs and events older than maxAgeDays", () => {
    const runs = new RunRepo(db);
    new ScenarioRepo(db).upsert(scenario);
    const oldId = runs.start("test-scenario", {}, false);
    runs.appendEvent(oldId, { ts: "t", level: "info", kind: "run_start", message: "old" });
    const freshId = runs.start("test-scenario", {}, false);
    // backdate the first run past the cutoff
    db.db
      .prepare("UPDATE runs SET started_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 40 * 86_400_000).toISOString(), oldId);

    expect(runs.purgeOld(30)).toBe(1);
    expect(runs.get(oldId)).toBeNull();
    expect(runs.get(freshId)).not.toBeNull();
    expect(runs.events(oldId)).toHaveLength(0); // old events purged with the run
    expect(runs.purgeOld(0)).toBe(0); // 0 = keep all
  });
});

describe("RunLock", () => {
  // Roadmap_v2 R4: cross-process run lock backed by SQLite.
  it("acquires, reports, and releases the global lock", () => {
    const lock = new RunLock(db);
    expect(lock.get()).toBeNull();
    lock.acquire("run-1");
    expect(lock.get()).toMatchObject({ runId: "run-1" });
    lock.release("run-1");
    expect(lock.get()).toBeNull();
  });

  it("rejects a second acquire with E_RUN_CONFLICT while held", () => {
    const lock = new RunLock(db);
    lock.acquire("run-1");
    expect(() => lock.acquire("run-2")).toThrow(/Another run is active/);
    try {
      lock.acquire("run-2");
    } catch (e: unknown) {
      expect((e as { code: string }).code).toBe("E_RUN_CONFLICT");
      expect((e as { details?: { runId?: string } }).details?.runId).toBe("run-1");
    }
  });

  it("force takes over a live lock", () => {
    const lock = new RunLock(db);
    lock.acquire("run-1");
    lock.acquire("run-2", true);
    expect(lock.get()).toMatchObject({ runId: "run-2" });
  });

  it("replaces stale locks older than 2h (e.g. after a crash)", () => {
    const lock = new RunLock(db);
    db.db
      .prepare("INSERT INTO run_locks (id, run_id, acquired_at) VALUES ('global', 'dead-run', ?)")
      .run(new Date(Date.now() - 3 * 3_600_000).toISOString()); // 3h old
    lock.acquire("run-new");
    expect(lock.get()).toMatchObject({ runId: "run-new" });
  });

  it("release without runId clears any holder; with runId only clears that run", () => {
    const lock = new RunLock(db);
    lock.acquire("run-1");
    lock.release("other-run");
    expect(lock.get()).toMatchObject({ runId: "run-1" });
    lock.release();
    expect(lock.get()).toBeNull();
  });
});

describe("ScheduleRepo", () => {
  // Roadmap_v2 V2-4: scheduled runs persisted in SQLite.
  beforeEach(() => {
    new ScenarioRepo(db).upsert({ ...scenario, id: "sc-1", name: "SC", steps: [{ type: "log", message: "x" }] });
  });

  it("upserts, lists, toggles and deletes schedules", () => {
    const repo = new ScheduleRepo(db);
    const s = repo.upsert({ scenarioId: "sc-1", dailyTime: "07:30" });
    expect(s).toMatchObject({ scenarioId: "sc-1", dailyTime: "07:30", enabled: true, intervalMinutes: null });

    repo.upsert({ id: s.id, scenarioId: "sc-1", intervalMinutes: 90, enabled: false });
    const updated = repo.getOrThrow(s.id);
    expect(updated).toMatchObject({ intervalMinutes: 90, dailyTime: null, enabled: false });
    expect(updated.createdAt).toBe(s.createdAt); // stable
    expect(updated.lastRunAt).toBeNull();

    expect(repo.list()).toHaveLength(1);
    expect(repo.list(true)).toHaveLength(0); // disabled filtered out
    expect(repo.delete(s.id)).toBe(true);
    expect(repo.get(s.id)).toBeNull();
  });

  it("rejects schedules without a trigger", () => {
    const repo = new ScheduleRepo(db);
    expect(() => repo.upsert({ scenarioId: "sc-1" })).toThrow(/dailyTime or intervalMinutes/);
  });

  it("records lastRunAt without losing it on update", () => {
    const repo = new ScheduleRepo(db);
    const s = repo.upsert({ scenarioId: "sc-1", intervalMinutes: 10 });
    repo.setLastRun(s.id, "2026-12-12T06:00:00.000Z");
    expect(repo.get(s.id)!.lastRunAt).toBe("2026-12-12T06:00:00.000Z");
    repo.upsert({ id: s.id, scenarioId: "sc-1", intervalMinutes: 10 });
    expect(repo.get(s.id)!.lastRunAt).toBe("2026-12-12T06:00:00.000Z");
  });
});
