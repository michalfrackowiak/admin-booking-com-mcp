import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { basename, join, normalize } from "node:path";
import { AppError, parseScenario, toAppError, type Config, type Logger } from "@abm/core";
import type { CdpBrowserProvider } from "@abm/browser";
import { Recorder, type DraftStep } from "@abm/recorder";
import type { Database, DatasetRepo, RunRepo, ScenarioRepo, ScheduleRepo } from "@abm/storage";
import type { RunManager, Scheduler } from "@abm/mcp-server";

export interface AdminDeps {
  provider: CdpBrowserProvider;
  config: Config;
  log: Logger;
  repos: { scenarios: ScenarioRepo; runs: RunRepo; datasets: DatasetRepo; schedules: ScheduleRepo };
  runManager: RunManager;
  scheduler?: Scheduler;
  db: Database;
}

/** Generate a fresh unique scenario id for duplicates. */
function uniqueCopyId(base: string, scenarios: ScenarioRepo): string {
  const stem = base.replace(/-copy-\d+$/, "");
  for (let n = 1; ; n++) {
    const candidate = `${stem}-copy-${n}`;
    if (!scenarios.get(candidate)) return candidate;
  }
}

export function createApi(deps: AdminDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { repos, runManager, provider, log } = deps;
  let recorder: Recorder | null = null;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean); // e.g. ["api","scenarios",":id","duplicate"]
    const method = req.method ?? "GET";
    const body = await readBody(req);

    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    try {
      // ---- scenarios ----
      if (parts[1] === "scenarios") {
        const id = parts[2];
        if (method === "GET" && !id) return json(200, { scenarios: repos.scenarios.list() });
        if (method === "PUT") {
          // id from the path or from the body (collection PUT)
          const bodyScenario = (body.scenario ?? {}) as Record<string, unknown>;
          const sid = id ?? (typeof bodyScenario.id === "string" ? bodyScenario.id : undefined);
          if (!sid) return json(400, { code: "E_SCHEMA_VALIDATION", message: "Scenario id required (path or body)" });
          const raw = typeof body.scenario === "object" && body.scenario !== null ? { ...bodyScenario, id: sid } : { ...body, id: sid };
          const parsed = parseScenario(raw);
          repos.scenarios.upsert(parsed);
          return json(200, { saved: parsed.id });
        }
        if (method === "GET" && id) {
          const s = repos.scenarios.get(id);
          return s ? json(200, s) : json(404, { code: "E_STORAGE", message: `Scenario not found: ${id}` });
        }
        if (method === "DELETE" && id) {
          return repos.scenarios.delete(id) ? json(200, { deleted: id }) : json(404, { code: "E_STORAGE", message: `Scenario not found: ${id}` });
        }
        if (method === "POST" && id && parts[3] === "duplicate") {
          const source = repos.scenarios.getOrThrow(id);
          const newId = uniqueCopyId(id, repos.scenarios);
          repos.scenarios.upsert({
            ...source,
            id: newId,
            name: `${source.name} (copy)`,
            steps: JSON.parse(JSON.stringify(source.steps)),
          });
          return json(200, { duplicatedTo: newId });
        }
      }

      // ---- runs ----
      if (parts[1] === "run" && method === "POST" && !parts[2]) {
        const runPromise = runManager.run(String(body.scenarioId), { params: (body.params ?? {}) as Record<string, unknown>, dryRun: Boolean(body.dryRun) });
        // the RunManager registers the run synchronously before its first await
        void runPromise.catch((e: unknown) => log.error({ err: String(e) }, "run crashed"));
        for (let i = 0; i < 50 && !runManager.lastRunId; i++) await new Promise((r) => setTimeout(r, 10));
        return json(202, { runId: runManager.lastRunId });
      }
      // run history (roadmap_v2 V2-3): newest first, optional scenario filter
      if (parts[1] === "runs" && !parts[2] && method === "GET") {
        const scenarioId = url.searchParams.get("scenarioId") ?? undefined;
        const runs = repos.runs.list(scenarioId).slice(0, 100);
        return json(200, {
          runs: runs.map((r) => ({
            id: r.id,
            scenarioId: r.scenarioId,
            status: r.status,
            dryRun: r.dryRun,
            error: r.error,
            startedAt: r.startedAt,
            finishedAt: r.finishedAt,
            durationMs: r.finishedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : null,
          })),
        });
      }
      // failure screenshots of a run (roadmap_v2 V2-3)
      if (parts[1] === "runs" && parts[2] && parts[3] === "screenshots" && method === "GET") {
        const dir = join(deps.config.exportDir, "screenshots", parts[2]);
        try {
          const files = (await readdir(dir)).filter((f) => f.endsWith(".png")).sort();
          return json(200, { runId: parts[2], screenshots: files });
        } catch {
          return json(200, { runId: parts[2], screenshots: [] });
        }
      }
      if (parts[1] === "runs" && parts[2] && method === "GET") {
        const status = runManager.status(parts[2]);
        if (!status) return json(404, { code: "E_STORAGE", message: "Run not found" });
        return json(200, { ...status, events: runManager.events(parts[2], 500) });
      }
      // screenshot file serving (path-traversal safe: basename only)
      if (parts[1] === "screenshots" && parts[2] && parts[3] && method === "GET") {
        const runId = parts[2];
        const file = basename(parts[3]);
        if (file !== parts[3] || !file.endsWith(".png")) return json(400, { code: "E_SCHEMA_VALIDATION", message: "Bad screenshot path" });
        try {
          const image = await readFile(join(deps.config.exportDir, "screenshots", runId, file));
          res.writeHead(200, { "content-type": "image/png" });
          return void res.end(image);
        } catch {
          return json(404, { code: "E_STORAGE", message: "Screenshot not found" });
        }
      }
      if (parts[1] === "run" && parts[2] === "control" && method === "POST") {
        if (body.action === "pause") runManager.pause();
        else if (body.action === "resume") runManager.resume();
        else if (body.action === "cancel") runManager.cancel();
        else throw new AppError("E_SCHEMA_VALIDATION", "action must be pause|resume|cancel");
        return json(200, { ok: true });
      }

      // ---- recording / session ----
      if (parts[1] === "record") {
        if (method === "POST" && parts[2] === "start") {
          const page = await provider.getPage();
          recorder = new Recorder(page);
          await recorder.start();
          return json(200, { recording: true, instruction: "Perform the flow in the Chrome window, then POST /api/record/stop." });
        }
        if (method === "POST" && parts[2] === "stop") {
          if (!recorder) return json(409, { code: "E_INTERNAL", message: "Not recording" });
          await recorder.stop();
          const steps: DraftStep[] = recorder.draft();
          recorder = null;
          return json(200, { steps });
        }
      }
      if (parts[1] === "login" && method === "POST") {
        const page = await provider.getPage();
        await page.goto(deps.config.extranetBaseUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
        return json(200, {
          opened: deps.config.extranetBaseUrl,
          instruction: "Log in manually in the Chrome window (2FA included). Session state refreshes in the header.",
        });
      }

      // ---- datasets ----
      if (parts[1] === "datasets" && method === "GET" && !parts[2]) {
        const name = url.searchParams.get("name") ?? undefined;
        if (name) {
          const ds = deps.repos.datasets.latest(name);
          return ds ? json(200, { name, createdAt: ds.createdAt, records: ds.records }) : json(404, { code: "E_STORAGE", message: `No dataset ${name}` });
        }
        return json(200, { datasets: deps.repos.datasets.list() });
      }
      if (parts[1] === "datasets" && parts[2] && parts[3] === "export" && method === "GET") {
        const ds = deps.repos.datasets.latest(parts[2]);
        if (!ds) return json(404, { code: "E_STORAGE", message: `No dataset ${parts[2]}` });
        const format = (url.searchParams.get("format") ?? "xlsx") as "json" | "csv" | "xlsx";
        const { exportRecords } = await import("@abm/exporters");
        const { exportFileName } = await import("@abm/mcp-server");
        const path = await exportRecords(ds.records, format, join(deps.config.exportDir, exportFileName(parts[2], format)));
        deps.repos.datasets.append(parts[2], ds.records, ds.runId);
        return json(200, { exported: path, format, records: ds.records.length });
      }
      // browser download of a dataset in both table formats (roadmap_v2 V2-3)
      if (parts[1] === "datasets" && parts[2] && parts[3] === "download" && method === "GET") {
        const ds = deps.repos.datasets.latest(parts[2]);
        if (!ds) return json(404, { code: "E_STORAGE", message: `No dataset ${parts[2]}` });
        const format = (url.searchParams.get("format") ?? "xlsx") as "json" | "csv" | "xlsx";
        if (!(["xlsx", "csv", "json"] as const).includes(format)) {
          return json(400, { code: "E_SCHEMA_VALIDATION", message: "format must be xlsx|csv|json" });
        }
        const { exportRecords } = await import("@abm/exporters");
        const { exportFileName } = await import("@abm/mcp-server");
        const path = await exportRecords(ds.records, format, join(deps.config.exportDir, exportFileName(parts[2], format)));
        const mime = format === "xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : format === "csv"
            ? "text/csv; charset=utf-8"
            : "application/json";
        res.writeHead(200, {
          "content-type": mime,
          "content-disposition": `attachment; filename="${basename(path)}"`,
        });
        return void res.end(await readFile(path));
      }

      // ---- scheduled runs (roadmap_v2 V2-4) ----
      if (parts[1] === "schedules") {
        const sid = parts[2];
        if (method === "GET" && !sid) return json(200, { schedules: repos.schedules.list() });
        if (method === "PUT") {
          const schedule = repos.schedules.upsert({
            id: sid,
            scenarioId: String(body.scenarioId ?? ""),
            dailyTime: body.dailyTime ? String(body.dailyTime) : null,
            intervalMinutes: body.intervalMinutes != null ? Number(body.intervalMinutes) : null,
            enabled: body.enabled === undefined ? true : Boolean(body.enabled),
          });
          return json(200, { saved: schedule.id });
        }
        if (method === "DELETE" && sid) {
          return repos.schedules.delete(sid) ? json(200, { deleted: sid }) : json(404, { code: "E_STORAGE", message: `No schedule ${sid}` });
        }
      }

      // ---- session status ----
      if (parts[1] === "session" && method === "GET") {
        if (!provider.isAttached()) return json(200, { attached: false, session: "not_attached" });
        const state = await provider.sessionState();
        return json(200, { attached: true, ...state });
      }

      return json(404, { code: "E_INTERNAL", message: `No route: ${method} ${url.pathname}` });
    } catch (e) {
      const err = toAppError(e);
      log.warn({ err: err.toJSON() }, "api error");
      return json(err.code === "E_SCHEMA_VALIDATION" ? 400 : 500, err.toJSON());
    }
  }

  return handle;
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    if (req.method === "GET" || req.method === "DELETE") return resolve({});
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        resolve(data ? (JSON.parse(data) as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    });
  });
}

/** Create the admin HTTP server: API under /api, static UI everywhere else. */
export function createAdminServer(deps: AdminDeps) {
  const api = createApi(deps);
  const staticRoot = fileURLToPath(new URL("../static", import.meta.url));
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) return api(req, res);
    try {
      let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
      if (path === "") path = "index.html";
      const body = await readFile(join(staticRoot, path));
      res.writeHead(200, { "content-type": path.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream" });
      res.end(body);
    } catch {
      const body = await readFile(join(staticRoot, "index.html"));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    }
  });
}
