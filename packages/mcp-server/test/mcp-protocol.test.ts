import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, type Deps } from "../src/server.js";
import { RunManager } from "../src/run-manager.js";
import type { CdpBrowserProvider } from "@abm/browser";
import type { Config, Logger, StepExecutor } from "@abm/core";
import { Database, DatasetRepo, RunRepo, ScenarioRepo, ScheduleRepo } from "@abm/storage";

let dir: string;
let db: Database;
let deps: Deps;
let client: Client;

const fakeLogger = { child: () => fakeLogger, info: () => {}, error: () => {}, warn: () => {}, debug: () => {} } as unknown as Logger;

function fakeExecutor(): StepExecutor {
  return {
    navigate: async () => undefined,
    click: async () => undefined,
    fill: async () => undefined,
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

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "abm-mcp-"));
  db = new Database(join(dir, "test.db"));
  const repos = { scenarios: new ScenarioRepo(db), runs: new RunRepo(db), datasets: new DatasetRepo(db), schedules: new ScheduleRepo(db) };
  const config = {
    stepTimeoutMs: 5000,
    stepDelayMs: 0,
    exportDir: join(dir, "exports"),
    extranetBaseUrl: "https://admin.booking.com",
  } as unknown as Config;
  const provider = {
    getPage: async () => ({}) as never,
    isAttached: () => false,
  } as unknown as CdpBrowserProvider;
  const runManager = new RunManager({ ...repos, provider, config, log: fakeLogger });
  deps = { provider, log: fakeLogger, config, db, repos, runManager };

  const server = buildServer(deps);
  client = new Client({ name: "test-client", version: "0.0.1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("MCP protocol surface", () => {
  it("exposes the full tool set for discovery", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "browser_open_login",
      "browser_status",
      "dataset_get",
      "dataset_list",
      "run_control",
      "run_events",
      "run_status",
      "run_wait",
      "scenario_delete",
      "scenario_get",
      "scenario_list",
      "scenario_run",
      "scenario_save",
      "schedule_delete",
      "schedule_list",
      "schedule_set",
    ]);
  });

  it("browser_status reports not_attached when Chrome is down", async () => {
    const res = await client.callTool({ name: "browser_status", arguments: {} });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload).toEqual({ attached: false, session: "not_attached" });
  });

  it("scenario_save validates and stores, scenario_list returns it, scenario_get roundtrips", async () => {
    const scenario = {
      id: "mcp-scenario",
      name: "Via MCP",
      steps: [{ type: "navigate", url: "https://mock.test" }],
    };
    const save = await client.callTool({ name: "scenario_save", arguments: { scenario } });
    expect(JSON.parse((save.content as Array<{ text: string }>)[0]!.text)).toMatchObject({ saved: "mcp-scenario", steps: 1 });

    const list = await client.callTool({ name: "scenario_list", arguments: {} });
    expect(JSON.parse((list.content as Array<{ text: string }>)[0]!.text).scenarios).toHaveLength(1);

    const got = await client.callTool({ name: "scenario_get", arguments: { id: "mcp-scenario" } });
    expect(JSON.parse((got.content as Array<{ text: string }>)[0]!.text)).toMatchObject({ id: "mcp-scenario", name: "Via MCP" });

    // invalid scenarios are rejected with a structured error
    const bad = await client.callTool({ name: "scenario_save", arguments: { scenario: { id: "x", name: "x", steps: [{ type: "nonsense" }] } } });
    expect(bad.isError).toBe(true);
    expect(JSON.parse((bad.content as Array<{ text: string }>)[0]!.text).code).toBe("E_SCHEMA_VALIDATION");
  });

  it("scenario_run executes and run_status/run_events report the outcome", async () => {
    await client.callTool({
      name: "scenario_save",
      arguments: { scenario: { id: "run-me", name: "Run me", steps: [{ type: "log", message: "hi" }] } },
    });
    const run = await client.callTool({ name: "scenario_run", arguments: { id: "run-me", dryRun: true } });
    const summary = JSON.parse((run.content as Array<{ text: string }>)[0]!.text);
    expect(summary.status).toBe("ok");

    const status = await client.callTool({ name: "run_status", arguments: { runId: summary.runId } });
    expect(JSON.parse((status.content as Array<{ text: string }>)[0]!.text).status).toBe("ok");

    const events = await client.callTool({ name: "run_events", arguments: { runId: summary.runId } });
    const eventList = JSON.parse((events.content as Array<{ text: string }>)[0]!.text).events;
    expect(eventList.some((e: { kind: string }) => e.kind === "run_end")).toBe(true);
  });

  it("dataset tools surface extracted data", async () => {
    deps.repos.datasets.append("res", [{ a: 1 }]);
    const got = await client.callTool({ name: "dataset_get", arguments: { name: "res" } });
    const payload = JSON.parse((got.content as Array<{ text: string }>)[0]!.text);
    expect(payload.records).toEqual([{ a: 1 }]);
  });

  // Roadmap_v2 R7: async runs — scenario_run with wait:false returns {runId}
  // immediately; run_wait blocks until a terminal status (or timeout).
  it("scenario_run with wait:false starts asynchronously; run_wait follows it", async () => {
    await client.callTool({
      name: "scenario_save",
      arguments: { scenario: { id: "async-run", name: "Async", steps: [{ type: "log", message: "hi" }] } },
    });
    const start = await client.callTool({ name: "scenario_run", arguments: { id: "async-run", wait: false } });
    const started = JSON.parse((start.content as Array<{ text: string }>)[0]!.text);
    expect(started).toMatchObject({ runId: expect.any(String), started: true });

    const wait = await client.callTool({ name: "run_wait", arguments: { runId: started.runId, timeoutMs: 5000 } });
    expect(JSON.parse((wait.content as Array<{ text: string }>)[0]!.text)).toMatchObject({
      runId: started.runId,
      status: "ok",
      timedOut: false,
    });
  });

  // Roadmap_v2 R14: scenarios and datasets are readable as MCP resources.
  it("serves scenarios:// and datasets:// resources", async () => {
    await client.callTool({
      name: "scenario_save",
      arguments: { scenario: { id: "res-scenario", name: "Resourced", steps: [{ type: "log", message: "hi" }] } },
    });
    deps.repos.datasets.append("res", [{ a: 1 }]);

    const list = await client.readResource({ uri: "scenarios://" });
    const scenarios = JSON.parse((list.contents[0]!.text as string));
    expect(scenarios).toEqual([expect.objectContaining({ id: "res-scenario", name: "Resourced", uri: "scenarios://res-scenario" })]);

    const one = await client.readResource({ uri: "scenarios://res-scenario" });
    expect(JSON.parse(one.contents[0]!.text as string)).toMatchObject({ id: "res-scenario", name: "Resourced" });

    const ds = await client.readResource({ uri: "datasets://res" });
    expect(JSON.parse(ds.contents[0]!.text as string)).toMatchObject({ name: "res", records: [{ a: 1 }] });

    // missing resources surface a structured error
    await expect(client.readResource({ uri: "scenarios://nope" })).rejects.toThrow(/not found/i);
  });

  it("offers the run-scenario prompt with guided steps", async () => {
    const prompt = await client.getPrompt({ name: "run-scenario", arguments: { id: "guided" } });
    const msg = prompt.messages[0]!;
    expect(msg.role).toBe("user");
    expect((msg.content as { type: string; text: string }).text).toContain("guided");
    expect((msg.content as { type: string; text: string }).text).toContain("dry run");
  });

  // Roadmap_v2 V2-4: schedule management via MCP.
  it("creates, lists and deletes schedules", async () => {
    await client.callTool({
      name: "scenario_save",
      arguments: { scenario: { id: "sched-scenario", name: "Sched", steps: [{ type: "log", message: "hi" }] } },
    });
    const savedRes = await client.callTool({ name: "schedule_set", arguments: { scenarioId: "sched-scenario", dailyTime: "07:30" } });
    const saved = JSON.parse((savedRes.content as Array<{ text: string }>)[0]!.text) as { saved: string };
    expect(saved.saved).toBeTruthy();

    const listRes = await client.callTool({ name: "schedule_list", arguments: {} });
    const list = JSON.parse((listRes.content as Array<{ text: string }>)[0]!.text) as { schedules: Array<Record<string, unknown>> };
    expect(list.schedules[0]).toMatchObject({ scenarioId: "sched-scenario", dailyTime: "07:30", enabled: true });

    // missing trigger kind is rejected
    const bad = await client.callTool({ name: "schedule_set", arguments: { scenarioId: "sched-scenario" } });
    expect(bad.isError).toBe(true);

    const delRes = await client.callTool({ name: "schedule_delete", arguments: { id: saved.saved } });
    expect(JSON.parse((delRes.content as Array<{ text: string }>)[0]!.text)).toEqual({ deleted: saved.saved });
  });
});
