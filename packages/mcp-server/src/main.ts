#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CdpBrowserProvider } from "@abm/browser";
import { createLogger, loadConfig, toAppError } from "@abm/core";
import { buildServer } from "./server.js";

async function main() {
  const config = loadConfig();
  const log = createLogger(config.logLevel).child({ module: "mcp" });
  const provider = new CdpBrowserProvider(config, log);
  const server = buildServer({ provider, log, extranetBaseUrl: config.extranetBaseUrl });

  process.on("SIGINT", () => {
    void provider.detach().then(() => process.exit(0));
  });

  await server.connect(new StdioServerTransport());
  log.info("MCP server listening on stdio");
}

main().catch((e) => {
  const err = toAppError(e);
  console.error(JSON.stringify(err.toJSON()));
  process.exit(1);
});
