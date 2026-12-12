# Installing admin-booking-com-mcp

Step-by-step install for non-developers: a fresh Windows (or macOS/Linux) machine
with Node.js 22 or newer, Chrome, and pnpm.

## What you get

- **MCP server** (`admin-booking-com-mcp`) — stdio MCP server for scenario
  CRUD, run control/status/events, datasets, browser session tools. Used by MCP
  clients (Claude Desktop, Claude Code, Cursor, …).
- **Admin panel** (`admin-booking-admin`) — single-page web UI on
  `http://127.0.0.1:<port>` (default `8765`) for editing scenarios, running
  steps, recording, schedules and notifications.
- **Browser** — attaches to your own Chrome (a dedicated profile is used); you log
  in manually to admin.booking.com.

## Prerequisites

- Node.js **>= 22** (download from <https://nodejs.org> or the Node installer)
- pnpm **>= 9** (`corepack enable` after installing Node, or `npm i -g pnpm`)
- Google Chrome (any recent version)

## Install

```text
git clone <this repo URL>
cd admin-booking-com-mcp
pnpm install
pnpm build
```

The two bins are exposed by the built packages. With this repo cloned and
installed, they are also linked into `node_modules/.bin`, so from the repo root
they can be run via `npx admin-booking-com-mcp` or
`npx admin-booking-admin`.

## Run the admin panel

```bash
npx admin-booking-admin
# or: node packages/admin/dist/main.js
```

Open <http://127.0.0.1:8765>. Click **Open login** and log in to admin.booking.com
manually (2FA included; credentials are never stored).

## Run the MCP server

From an MCP client (Claude Desktop config / Claude Code `claude mcp add`, etc.):

```json
{
  "mcpServers": {
    "admin-booking-com": {
      "command": "node",
      "args": ["/absolute/path/to/admin-booking-com-mcp/packages/mcp-server/dist/main.js"]
    }
  }
}
```

Tools: `browser_status`, `browser_open_login`, `scenario_list/get/save/delete`,
`scenario_run`, `run_status`, `run_events`, `run_control`, `dataset_list`,
`dataset_get`, plus resources `scenarios://`, `scenarios://{id}`, `datasets://{name}`
and the prompt `run-scenario`.

## Configuration

Defaults live in `~/.admin-booking-com-mcp/`. To override, create
`~/.admin-booking-com-mcp/config.json` (keys are the schema names; the file must
be valid JSON). Env overrides use the prefix `BOOKING_MCP_`, e.g.
`BOOKING_MCP_DB_PATH`.

## Optional Windows shortcut

A helper script creates a Start-menu shortcut that launches the admin panel
(`scripts/admin-autostart.ps1`).

## Development (optional)

See [`README.md`](./README.md). Tests: `pnpm test`. Mock extranet: `pnpm serve:mock`.
