#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CdpBrowserProvider } from "@abm/browser";
import { createLogger, loadConfig, toAppError } from "@abm/core";
import { Database, DatasetRepo, RunLock, RunRepo, ScenarioRepo, ScheduleRepo } from "@abm/storage";
import { mkdirSync } from "node:fs";
import { buildServer } from "./server.js";
import { RunManager } from "./run-manager.js";

async function main() {
  const config = loadConfig();
  const log = createLogger(config.logLevel).child({ module: "mcp" });

  mkdirSync(config.exportDir, { recursive: true });
  const db = new Database(config.dbPath);
  const repos = {
    scenarios: new ScenarioRepo(db),
    runs: new RunRepo(db),
    datasets: new DatasetRepo(db),
    schedules: new ScheduleRepo(db),
  };
  const provider = new CdpBrowserProvider(config, log);
  const runManager = new RunManager({ ...repos, runLock: new RunLock(db), provider, config, log });
  runManager.maintain(); // retention: purge old runs + prune screenshots (roadmap_v2 R5)

  const server = buildServer({ provider, log, config, db, repos, runManager });

  process.on("SIGINT", async () => {
    runManager.cancel();
    await provider.detach().then(() => process.exit(0));
  });

  await server.connect(new StdioServerTransport());
  log.info("MCP server listening on stdio");
}

main().catch((e) => {
  const err = toAppError(e);
  console.error(JSON.stringify(err.toJSON()));
  process.exit(1);
});
