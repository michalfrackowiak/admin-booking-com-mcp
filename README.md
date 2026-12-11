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
| 2 | Scenario model, storage, linear runner | in progress |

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
`packages/mcp-server/dist/main.js`. Tools: `browser_status`, `browser_open_login`.
Log in manually in the opened Chrome window (2FA included) — credentials are
never stored or handled by this server.

## Packages

- `packages/core` — config (file + env), logging, error taxonomy
- `packages/browser` — `BrowserProvider` (CDP attach, ADR-001), Chrome launcher, session health
- `packages/mcp-server` — MCP tool surface (stdio)
