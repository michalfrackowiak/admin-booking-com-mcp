import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, ZodError } from "zod";
import { AppError } from "@abm/core";
import type { CdpBrowserProvider } from "@abm/browser";
import type { Config, Logger } from "@abm/core";
import type { Database, DatasetRepo, RunRepo, ScenarioRepo, ScheduleRepo } from "@abm/storage";
import type { RunManager } from "./run-manager.js";

export interface Deps {
  provider: CdpBrowserProvider;
  log: Logger;
  config: Config;
  db: Database;
  repos: { scenarios: ScenarioRepo; runs: RunRepo; datasets: DatasetRepo; schedules: ScheduleRepo };
  runManager: RunManager;
}

function text(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

function fail(e: unknown) {
  if (e instanceof ZodError) {
    e = new AppError("E_SCHEMA_VALIDATION", e.message, { issues: e.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  }
  const err = e as { code?: string; message?: string; details?: unknown };
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify({ code: err.code ?? "E_INTERNAL", message: err.message, details: err.details }) }],
  };
}

/** Build the MCP server: browser, scenario CRUD, runs, datasets. */
export function buildServer(deps: Deps): McpServer {
  const server = new McpServer({ name: "admin-booking-com-mcp", version: "0.1.0" });
  const { provider, repos, runManager, config } = deps;

  // ---- browser session ----
  server.registerTool(
    "browser_status",
    {
      title: "Browser status",
      description:
        "Report the state of the extranet browser session: whether Chrome is attached and whether the user is logged in to admin.booking.com. Run this before any scenario work.",
      inputSchema: {},
    },
    async () => {
      try {
        if (!provider.isAttached()) return text({ attached: false, session: "not_attached" as const });
        const { state, url, title } = await provider.sessionState();
        return text({ attached: true, session: state, url, title });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "browser_open_login",
    {
      title: "Open browser for login",
      description:
        "Open (or focus) the dedicated Chrome window on the Booking.com extranet login page so the user can log in manually. 2FA is completed by the user in that window. Never ask the user for their credentials.",
      inputSchema: { url: z.string().url().optional() },
    },
    async ({ url }) => {
      try {
        const target = url ?? config.extranetBaseUrl;
        const page = await provider.getPage();
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: 45_000 });
        return text({
          opened: target,
          instruction: "A Chrome window is open. Log in manually (2FA included), then call browser_status.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---- scenario CRUD ----
  server.registerTool(
    "scenario_list",
    { title: "List scenarios", description: "List all stored scenarios with id, name, tags and last update time.", inputSchema: {} },
    async () => {
      try {
        return text({ scenarios: repos.scenarios.list() });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "scenario_get",
    {
      title: "Get scenario",
      description: "Fetch one scenario, fully validated, including all steps.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) => {
      try {
        const scenario = repos.scenarios.get(id);
        return scenario ? text(scenario) : fail({ code: "E_STORAGE", message: `Scenario not found: ${id}` });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "scenario_save",
    {
      title: "Save scenario",
      description:
        "Create or update a scenario from its JSON definition. The scenario is validated against the DSL schema; validation errors are returned as E_SCHEMA_VALIDATION. Recording drafts (from the admin panel) can be pasted here as steps.",
      inputSchema: { scenario: z.unknown() },
    },
    async ({ scenario }) => {
      try {
        const { parseScenario } = await import("@abm/core");
        const parsed = parseScenario(scenario);
        repos.scenarios.upsert(parsed);
        return text({ saved: parsed.id, name: parsed.name, steps: parsed.steps.length });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "scenario_delete",
    { title: "Delete scenario", description: "Delete a scenario by id.", inputSchema: { id: z.string().min(1) } },
    async ({ id }) => {
      try {
        const deleted = repos.scenarios.delete(id);
        return deleted ? text({ deleted: id }) : fail({ code: "E_STORAGE", message: `Scenario not found: ${id}` });
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---- runs ----
  server.registerTool(
    "scenario_run",
    {
      title: "Run scenario",
      description:
        "Run a scenario end-to-end in the logged-in browser and return the run summary (status, datasets). Supports dryRun (reads/assertions only, mutating steps reported but skipped), params overrides for value templating, and wait (default true; wait: false starts the run and returns {runId} immediately — follow with run_wait/run_status). Only one run may be active; E_RUN_CONFLICT is returned otherwise.",
      inputSchema: {
        id: z.string().min(1),
        params: z.record(z.unknown()).optional(),
        dryRun: z.boolean().optional(),
        wait: z.boolean().optional(),
      },
    },
    async ({ id, params, dryRun, wait }) => {
      try {
        if (wait === false) {
          return text({ ...runManager.start(id, { params, dryRun }), started: true });
        }
        return text(await runManager.run(id, { params, dryRun }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "run_wait",
    {
      title: "Wait for run",
      description:
        "Block until the run reaches a terminal status (ok/failed/cancelled) or the timeout elapses; returns {runId, status, timedOut}. Use after scenario_run with wait: false.",
      inputSchema: { runId: z.string().min(1), timeoutMs: z.number().int().min(100).max(3_600_000).optional() },
    },
    async ({ runId, timeoutMs }) => {
      try {
        return text(await runManager.waitFor(runId, timeoutMs ?? 300_000));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "run_status",
    { title: "Run status", description: "Status (running/paused/ok/failed/cancelled) of a run by id.", inputSchema: { runId: z.string().min(1) } },
    async ({ runId }) => {
      const status = runManager.status(runId);
      return status ? text(status) : fail({ code: "E_STORAGE", message: `Run not found: ${runId}` });
    },
  );

  server.registerTool(
    "run_events",
    { title: "Run events", description: "The per-step event log of a run (step starts/ends, logs, failures).", inputSchema: { runId: z.string().min(1), limit: z.number().int().min(1).max(1000).optional() } },
    async ({ runId, limit }) => {
      try {
        return text({ runId, events: runManager.events(runId, limit ?? 200) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "run_control",
    {
      title: "Run control",
      description: "Pause, resume or cancel the active run.",
      inputSchema: { action: z.enum(["pause", "resume", "cancel"]) },
    },
    async ({ action }) => {
      try {
        if (action === "pause") runManager.pause();
        else if (action === "resume") runManager.resume();
        else runManager.cancel();
        return text({ action, ok: true });
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---- datasets ----
  server.registerTool(
    "dataset_list",
    { title: "List datasets", description: "List extracted datasets (optionally filtered by name) with record counts.", inputSchema: { name: z.string().optional() } },
    async ({ name }) => {
      try {
        return text({ datasets: repos.datasets.list(name) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "dataset_get",
    {
      title: "Get dataset",
      description: "Fetch the records of the most recent dataset with the given name.",
      inputSchema: { name: z.string().min(1) },
    },
    async ({ name }) => {
      try {
        const ds = repos.datasets.latest(name);
        return ds
          ? text({ name, createdAt: ds.createdAt, records: ds.records })
          : fail({ code: "E_STORAGE", message: `No dataset named ${name}` });
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---- scheduled runs (roadmap_v2 V2-4) ----
  server.registerTool(
    "schedule_list",
    {
      title: "List schedules",
      description: "List scheduled scenario runs (daily HH:MM or interval-based) with their enabled state.",
      inputSchema: {},
    },
    async () => {
      try {
        return text({ schedules: repos.schedules.list() });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "schedule_set",
    {
      title: "Create or update schedule",
      description:
        "Create (or update, with id) a scheduled run: dailyTime 'HH:MM' local, or every N minutes. Enabled by default. Runs through the same single-run lock as manual runs.",
      inputSchema: {
        id: z.string().optional(),
        scenarioId: z.string().min(1),
        dailyTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        intervalMinutes: z.number().int().min(1).max(60 * 24 * 30).optional(),
        enabled: z.boolean().optional(),
      },
    },
    async ({ id, scenarioId, dailyTime, intervalMinutes, enabled }) => {
      try {
        if (!dailyTime && !intervalMinutes) {
          throw new AppError("E_SCHEMA_VALIDATION", "Provide dailyTime ('HH:MM') or intervalMinutes");
        }
        repos.scenarios.getOrThrow(scenarioId); // must exist
        const schedule = repos.schedules.upsert({ id, scenarioId, dailyTime: dailyTime ?? null, intervalMinutes: intervalMinutes ?? null, enabled });
        return text({ saved: schedule.id });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "schedule_delete",
    {
      title: "Delete schedule",
      description: "Remove a scheduled run by id.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) => {
      try {
        return repos.schedules.delete(id) ? text({ deleted: id }) : fail({ code: "E_STORAGE", message: `No schedule ${id}` });
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---- resources (roadmap_v2 R14) ----
  server.registerResource(
    "scenarios",
    "scenarios://",
    { title: "Scenarios", description: "All stored scenarios (metadata + link to each)." },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(
            repos.scenarios.list().map((s) => ({ uri: `scenarios://${s.id}`, id: s.id, name: s.name, tags: s.tags, updatedAt: s.updatedAt })),
            null,
            2,
          ),
        },
      ],
    }),
  );

  server.registerResource(
    "scenario",
    new ResourceTemplate("scenarios://{id}", {
      list: async () => ({
        resources: repos.scenarios.list().map((s) => ({ uri: `scenarios://${s.id}`, name: s.name, mimeType: "application/json", title: s.name })),
      }),
    }),
    { title: "Scenario", description: "A stored scenario (full DSL JSON) by id." },
    async (uri, { id }) => {
      const scenario = repos.scenarios.get(String(id));
      if (!scenario) throw new AppError("E_STORAGE", `Scenario not found: ${id}`);
      return {
        contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(scenario, null, 2) }],
      };
    },
  );

  server.registerResource(
    "dataset",
    new ResourceTemplate("datasets://{name}", {
      list: async () => ({
        resources: repos.datasets
          .list()
          .filter((d, i, all) => all.findIndex((x) => x.name === d.name) === i) // unique names
          .map((d) => ({ uri: `datasets://${d.name}`, name: d.name, mimeType: "application/json", title: d.name })),
      }),
    }),
    { title: "Dataset", description: "Records of the most recent dataset with the given name." },
    async (uri, { name }) => {
      const ds = repos.datasets.latest(String(name));
      if (!ds) throw new AppError("E_STORAGE", `No dataset named ${name}`);
      return {
        contents: [
          { uri: uri.href, mimeType: "application/json", text: JSON.stringify({ name: ds.name, createdAt: ds.createdAt, runId: ds.runId, records: ds.records }, null, 2) },
        ],
      };
    },
  );

  // ---- prompts (roadmap_v2 R14) ----
  server.registerPrompt(
    "run-scenario",
    {
      title: "Run scenario",
      description: "Guided flow: review the scenario, dry-run first, then a real run, and read the extracted datasets.",
      argsSchema: {
        id: z.string().describe("Scenario id to run"),
        dryRun: z
          .enum(["true", "false"])
          .optional()
          .describe("Start with a dry run (default true) to validate before touching the extranet"),
      },
    },
    ({ id, dryRun }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `Run the scenario "${id}" against the extranet.`,
              "",
              "1. Call scenario_get to review its steps and values; adjust values with scenario_save if needed.",
              `2. Start with a ${dryRun === "false" ? "real run" : "dry run (dryRun: true)"}: call scenario_run${dryRun === "false" ? " with dryRun omitted" : " with dryRun: true"} — pass params overrides the user supplied.`,
              "3. Report the run summary; on failure read run_events for the failing stepId and suggest a fix.",
              "4. When the dry run is clean (or the user confirms), run for real and then read dataset_list / dataset_get for anything the scenario extracted.",
              "5. If a run fails with E_RUN_CONFLICT or the session is logged out, tell the user — do not retry blindly.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}
