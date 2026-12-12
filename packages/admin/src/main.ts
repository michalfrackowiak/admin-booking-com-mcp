#!/usr/bin/env node
// Standalone admin panel: http://127.0.0.1:<port> — shares the browser (CDP)
// and the SQLite database (WAL) with the MCP server process.
import { CdpBrowserProvider } from "@abm/browser";
import { createLogger, loadConfig, toAppError } from "@abm/core";
import { Database, DatasetRepo, RunLock, RunRepo, ScenarioRepo, ScheduleRepo } from "@abm/storage";
import { RunManager, Scheduler } from "@abm/mcp-server";
import { mkdirSync } from "node:fs";
import { createAdminServer } from "./api.js";

async function main() {
  const config = loadConfig();
  const log = createLogger(config.logLevel).child({ module: "admin" });
  const port = Number(process.argv[2] ?? process.env["BOOKING_MCP_ADMIN_PORT"] ?? 8765);

  mkdirSync(config.exportDir, { recursive: true });
  const db = new Database(config.dbPath);
  const repos = { scenarios: new ScenarioRepo(db), runs: new RunRepo(db), datasets: new DatasetRepo(db), schedules: new ScheduleRepo(db) };
  const provider = new CdpBrowserProvider(config, log);
  const runManager = new RunManager({ ...repos, runLock: new RunLock(db), provider, config, log });
  runManager.maintain(); // retention: purge old runs + prune screenshots (roadmap_v2 R5)

  const scheduler = new Scheduler({ schedules: repos.schedules, runManager, config, log });
  scheduler.start(); // scheduled runs fire here, honoring the run lock (roadmap_v2 V2-4)

  const server = createAdminServer({ provider, config, log, db, repos, runManager, scheduler });
  server.listen(port, "127.0.0.1", () => {
    log.info(`admin panel on http://127.0.0.1:${port}`);
  });

  process.on("SIGINT", () => {
    runManager.cancel();
    void provider.detach().then(() => process.exit(0));
  });
}

main().catch((e) => {
  const err = toAppError(e);
  console.error(JSON.stringify(err.toJSON()));
  process.exit(1);
});
