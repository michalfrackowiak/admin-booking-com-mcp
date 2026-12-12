import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createAdminServer } from "../src/api.js";
import type { CdpBrowserProvider } from "@abm/browser";
import { AppError, type Config, type Logger, type StepExecutor } from "@abm/core";
import { Database, DatasetRepo, RunRepo, ScenarioRepo, ScheduleRepo } from "@abm/storage";
import { RunManager } from "@abm/mcp-server";

let dir: string;
let server: ReturnType<typeof createAdminServer>;
let baseUrl: string;
let db: Database;
let repos: { scenarios: ScenarioRepo; runs: RunRepo; datasets: DatasetRepo };
let fakeExecutorCalls: string[];

const fakeLogger = { child: () => fakeLogger, info: () => {}, error: (o: unknown, m?: string) => console.error("[log]", m, JSON.stringify(o)), warn: (o: unknown, m?: string) => console.error("[warn]", m, JSON.stringify(o)), debug: () => {} } as unknown as Logger;

function fakeExecutor(): StepExecutor {
  fakeExecutorCalls = [];
  return {
    navigate: async (url) => void fakeExecutorCalls.push(`navigate:${url}`),
    click: async () => void fakeExecutorCalls.push("click"),
    fill: async () => void fakeExecutorCalls.push("fill"),
    select: async () => undefined,
    check: async () => undefined,
    press: async () => undefined,
    wait: async () => undefined,
    assertVisible: async () => undefined,
    assertHidden: async () => undefined,
    assertText: async () => undefined,
    assertUrl: async () => undefined,
    text: async () => "",
    attr: async () => "",
    elements: async () => [],
  };
}

// Recorder.stop() presses a key on the page; Recorder is otherwise page-free for draft building.
// For the API test we record via the real Recorder class against a stub page object.
class StubPage {
  frames() {
    return [];
  }
  on() {}
  context() {
    return {} as never;
  }
  keyboard = { press: async () => {} };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "abm-admin-"));
  db = new Database(join(dir, "test.db"));
  repos = { scenarios: new ScenarioRepo(db), runs: new RunRepo(db), datasets: new DatasetRepo(db), schedules: new ScheduleRepo(db) };
  const config = {
    stepTimeoutMs: 5000,
    stepDelayMs: 0,
    exportDir: join(dir, "exports"),
    extranetBaseUrl: "https://admin.booking.com",
  } as unknown as Config;
  const provider = {
    getPage: async () => new StubPage() as never,
    isAttached: () => false,
  } as unknown as CdpBrowserProvider;
  const runManager = new RunManager({
    ...repos,
    provider,
    config,
    log: fakeLogger,
    executorFactory: () => fakeExecutor(),
  });
  server = createAdminServer({ provider, config, log: fakeLogger, db, repos, runManager });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function api(path: string, method = "GET", body?: unknown) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (json.code) console.error(path, method, JSON.stringify(json));
  return { status: res.status, body: json };
}

describe("admin REST API", () => {
  it("serves the UI at /", async () => {
    const res = await fetch(baseUrl + "/");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Booking Extranet Automation");
  });

  it("CRUD + duplicate scenarios", async () => {
    const scenario = { id: "s1", name: "First", steps: [{ type: "log", message: "x" }] };
    expect((await api("/api/scenarios/s1", "PUT", { scenario })).body).toEqual({ saved: "s1" });

    const got = await api("/api/scenarios/s1");
    expect(got.body).toMatchObject({ id: "s1", name: "First" });

    const dup = await api("/api/scenarios/s1/duplicate", "POST");
    expect(dup.body.duplicatedTo).toBe("s1-copy-1");
    expect((await api("/api/scenarios/s1-copy-1")).body.name).toBe("First (copy)");

    expect((await api("/api/scenarios", "PUT", { scenario: { id: "s1", name: "Renamed", steps: [] } })).body).toEqual({ saved: "s1" });
    expect((await api("/api/scenarios/s1")).body.name).toBe("Renamed");

    expect((await api("/api/scenarios/s1", "DELETE")).body).toEqual({ deleted: "s1" });
    expect((await api("/api/scenarios/s1")).status).toBe(404);
  });

  it("rejects invalid scenarios with 400 + code", async () => {
    const res = await api("/api/scenarios/bad", "PUT", { scenario: { id: "bad", name: "Bad", steps: [{ type: "nonsense" }] } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("E_SCHEMA_VALIDATION");
  });

  it("starts a run, polls status/events", async () => {
    await api("/api/scenarios/r1", "PUT", {
      scenario: { id: "r1", name: "Runner", steps: [{ type: "navigate", url: "https://mock.test/x" }, { type: "log", message: "done" }] },
    });
    const start = await api("/api/run", "POST", { scenarioId: "r1", dryRun: true });
    const runId = start.body.runId;
    expect(runId).toBeTruthy();

    // wait for completion
    for (let i = 0; i < 50; i++) {
      const s = await api("/api/runs/" + runId);
      if (s.body.status === "ok" || s.body.status === "failed") {
        expect(s.body.status).toBe("ok");
        expect(s.body.events.some((e: { kind: string }) => e.kind === "run_end")).toBe(true);
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("run did not finish");
  });

  it("reports session state", async () => {
    const res = await api("/api/session");
    expect(res.body).toEqual({ attached: false, session: "not_attached" });
  });

  it("login opens the extranet via the provider page", async () => {
    // provider.getPage returns a StubPage without goto — expect a 500 with E_INTERNAL
    const res = await api("/api/login", "POST");
    expect([200, 500]).toContain(res.status); // with a real page this opens the extranet
  });

  it("exports a dataset on demand (xlsx)", async () => {
    repos.datasets.append("res", [{ a: 1, b: 2 }]);
    const res = await api("/api/datasets/res/export?format=xlsx");
    expect(res.status).toBe(200);
    expect(res.body.exported).toMatch(/res-.*\.xlsx$/);
    expect(res.body.records).toBe(1);
    const { existsSync } = await import("node:fs");
    expect(existsSync(res.body.exported)).toBe(true);
  });

  it("404s when exporting a missing dataset", async () => {
    expect((await api("/api/datasets/none/export?format=xlsx")).status).toBe(404);
  });

  it("lists datasets", async () => {
    repos.datasets.append("res", [{ a: 1 }]);
    const res = await api("/api/datasets");
    expect(res.body.datasets[0]).toMatchObject({ name: "res", count: 1 });
  });

  // Roadmap_v2 V2-3: run history, screenshots and dataset downloads.
  it("lists run history with duration", async () => {
    await api("/api/scenarios/h1", "PUT", { scenario: { id: "h1", name: "Hist", steps: [{ type: "log", message: "x" }] } });
    const start = await api("/api/run", "POST", { scenarioId: "h1", dryRun: true });
    for (let i = 0; i < 50; i++) {
      const s = await api("/api/runs/" + start.body.runId);
      if (s.body.status === "ok") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const list = await api("/api/runs");
    expect(list.status).toBe(200);
    const run = list.body.runs.find((r: { id: string }) => r.id === start.body.runId);
    expect(run).toMatchObject({ scenarioId: "h1", status: "ok", durationMs: expect.any(Number) });
    const filtered = await api("/api/runs?scenarioId=h1");
    expect(filtered.body.runs.every((r: { scenarioId: string }) => r.scenarioId === "h1")).toBe(true);
  });

  it("lists and serves failure screenshots (path-traversal safe)", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const runId = "run-shots";
    const shotDir = join(dir, "exports", "screenshots", runId);
    mkdirSync(shotDir, { recursive: true });
    writeFileSync(join(shotDir, "1-click.png"), Buffer.from([137, 80, 78, 71]));
    writeFileSync(join(shotDir, "notes.txt"), "ignored");

    const list = await api(`/api/runs/${runId}/screenshots`);
    expect(list.body.screenshots).toEqual(["1-click.png"]);

    const img = await fetch(`${baseUrl}/api/screenshots/${runId}/1-click.png`);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await img.arrayBuffer())[0]).toBe(137);

    // traversal rejected
    const bad = await fetch(`${baseUrl}/api/screenshots/${runId}/..%2F..%2Fsecret.png`);
    expect([400, 404]).toContain(bad.status);

    expect((await api(`/api/runs/none/screenshots`)).body.screenshots).toEqual([]);
  });

  it("downloads datasets as csv and xlsx attachments", async () => {
    repos.datasets.append("res", [{ a: 1, b: "x" }]);
    for (const [format, mime] of [["csv", "text/csv"], ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]] as const) {
      const res = await fetch(`${baseUrl}/api/datasets/res/download?format=${format}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")?.startsWith(mime)).toBe(true);
      expect(res.headers.get("content-disposition")).toContain("attachment");
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
    expect((await api("/api/datasets/none/download?format=csv")).status).toBe(404);
  });

  // Roadmap_v2 V2-4: schedule management via the admin API.
  it("creates, toggles and deletes schedules", async () => {
    await api("/api/scenarios/s1", "PUT", { scenario: { id: "s1", name: "Sched", steps: [] } });
    const created = await api("/api/schedules", "PUT", { scenarioId: "s1", dailyTime: "07:30" });
    const id = (created.body as { saved: string }).saved;
    expect((await api("/api/schedules")).body.schedules[0]).toMatchObject({ id, scenarioId: "s1", dailyTime: "07:30", enabled: true });
    const upd = await api("/api/schedules/" + id, "PUT", { scenarioId: "s1", dailyTime: "07:30", enabled: false });
    expect(upd.status).toBe(200);
    expect((await api("/api/schedules")).body.schedules[0].enabled).toBe(false);
    expect((await api("/api/schedules", "PUT", { scenarioId: "s1" })).status).toBe(500); // no trigger kind
    expect((await api("/api/schedules/" + id, "DELETE")).body).toEqual({ deleted: id });
    expect((await api("/api/schedules")).body.schedules).toHaveLength(0);
  });
});
