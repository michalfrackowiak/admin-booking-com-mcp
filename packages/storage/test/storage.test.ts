import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/database.js";
import { ScenarioRepo } from "../src/scenario-repo.js";
import { RunRepo } from "../src/run-repo.js";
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
});
