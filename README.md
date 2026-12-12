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
| 7 | Admin panel (API + UI) | ✅ |
| 8 | MCP tool surface (scenario CRUD, runs, datasets) | ✅ |
| 9 | Hardening, confirm mode, docs, CI | ✅ code-side; live soak test pending user |
| 10 | Scheduler & notifications | ✅ (roadmap_v2 Phase V2-4) |
| 11 | Admin UI as editor | ✅ (roadmap_v2 Phase V2-3) |
| 12 | Packaging, install & release | ✅ (roadmap_v2 Phase V2-5: INSTALL.md, release workflow, version bump checklist) |

## Development

```bash
pnpm install
pnpm build        # tsc -b across all packages
pnpm test         # vitest (unit + real-browser integration vs mock extranet)

pnpm spike:cdp    # phase-0 live spike: launch Chrome, attach over CDP (manual)
pnpm serve:mock   # serve the mock extranet fixture site
node packages/admin/dist/main.js   # admin panel on http://127.0.0.1:8765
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

- `packages/core` — config (file + env), logging, error taxonomy, scenario DSL schema, expression engine, interpreter, run controller
- `packages/browser` — `BrowserProvider` (CDP attach, ADR-001), Chrome launcher, session health, Playwright step executor with locator fallback
- `packages/recorder` — injected capture script, ranked selector generation, draft steps
- `packages/storage` — SQLite (scenarios, runs, run events, datasets)
- `packages/exporters` — JSON/CSV/XLSX export
- `packages/mcp-server` — MCP tool surface (stdio) + `RunManager`
- `packages/admin` — admin panel (REST API + web UI)

## Docs

- [`docs/dsl.md`](./docs/dsl.md) — scenario DSL reference
- [`docs/troubleshooting.md`](./docs/troubleshooting.md)
- [`docs/adr/`](./docs/adr/) — architecture decisions
- [`INSTALL.md`](./INSTALL.md) — install for non-developers
- [`RELEASE.md`](./RELEASE.md) — release checklist
- [`roadmap.md`](./roadmap.md) — full plan (v1)
- [`roadmap_v2.md`](./roadmap_v2.md) — roadmap v2 (status per phase)
