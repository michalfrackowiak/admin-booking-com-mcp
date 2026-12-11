import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CdpBrowserProvider } from "@abm/browser";
import type { Logger } from "@abm/core";

export interface Deps {
  provider: CdpBrowserProvider;
  log: Logger;
  extranetBaseUrl: string;
}

function text(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

/** Build the MCP server with the browser tool surface (Phase 1 skeleton). */
export function buildServer(deps: Deps): McpServer {
  const server = new McpServer({ name: "admin-booking-com-mcp", version: "0.1.0" });

  server.registerTool(
    "browser_status",
    {
      title: "Browser status",
      description:
        "Report the state of the extranet browser session: whether Chrome is attached and whether the user is logged in to admin.booking.com. Run this before any scenario work.",
      inputSchema: {},
    },
    async () => {
      if (!deps.provider.isAttached()) {
        return text({ attached: false, session: "not_attached" as const });
      }
      const { state, url, title } = await deps.provider.sessionState();
      return text({ attached: true, session: state, url, title });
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
      const target = url ?? deps.extranetBaseUrl;
      const page = await deps.provider.getPage();
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 45_000 });
      deps.log.info({ url: target }, "opened browser for manual login");
      return text({
        opened: target,
        instruction: "A Chrome window is open. Log in manually (2FA included), then call browser_status.",
      });
    },
  );

  return server;
}
