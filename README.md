# admin-booking-com-mcp

Local MCP server that records and replays admin scenarios on the Booking.com
extranet (admin.booking.com). The user logs in manually in a real Chrome window;
this server drives that browser over CDP to run record/edit/run scenarios with
values, conditionals, loops and data export.

See [`roadmap.md`](./roadmap.md) for the full plan and
[`docs/adr/`](./docs/adr/) for architectural decisions.

## Status

| Phase | Scope | State |
| --- | --- | --- |
| 0 | Discovery spikes, ADRs | ✅ ADRs accepted; live spike scripted (`pnpm spike:cdp`) |
| 1 | Foundation: monorepo, browser provider, session health, MCP skeleton | ✅ |
| 2 | Scenario model, storage, linear runner | ✅ |
| 3 | Recorder (capture script, selector generator, drafts) | ✅ machinery; live-site validation pending user |
| 4–5 | Expressions, conditionals, loops | ✅ |
| 6 | Extraction and export (extractTable, datasets, XLSX/CSV/JSON) | ✅ |
| 7 | Admin panel | pending |
| 8 | MCP tool surface (scenario CRUD, runs, datasets) | ✅ |
| 9 | Hardening, confirm mode, docs | pending |

## Development

```bash
pnpm install
pnpm build        # tsc -b across all packages
pnpm test         # vitest

pnpm spike:cdp    # phase-0 live spike: launch Chrome, attach over CDP (manual)
pnpm serve:mock   # serve the mock extranet fixture site (tests)
```

### Run the MCP server locally

```bash
node packages/mcp-server/dist/main.js
```

Register it in your MCP client with command `node` and args
`packages/mcp-server/dist/main.js`. Tools:

- Session: `browser_status`, `browser_open_login` (log in manually in the opened Chrome; 2FA included — credentials are never stored)
- Scenarios: `scenario_list`, `scenario_get`, `scenario_save`, `scenario_delete`
- Runs: `scenario_run` (with `params` overrides and `dryRun`), `run_status`, `run_events`, `run_control`
- Data: `dataset_list`, `dataset_get`

The reference scenario `scenarios/reference-reservations-export.json` collects all
reservations from all properties into a deduplicated XLSX/JSON export — adapt its
locators from a recorded session on the live extranet.

## Packages

- `packages/core` — config (file + env), logging, error taxonomy
- `packages/browser` — `BrowserProvider` (CDP attach, ADR-001), Chrome launcher, session health
- `packages/mcp-server` — MCP tool surface (stdio)
