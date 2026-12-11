# ADR-002: Build on Playwright — do not fork Playwright MCP

- Status: **Accepted**
- Date: 2026-12
- Deciders: Dr. Michal Frackowiak, code agent

## Context

Playwright MCP offers browser control tools, but this project needs its own
long-lived state: scenarios, runs, datasets, an admin panel and a domain-specific
scenario DSL.

## Options considered

1. **Fork Playwright MCP** — rejected. Our needs (persistent storage, scenario
   engine, UI) do not fit its tool-per-action model; a fork carries a permanent
   upstream-merge burden.
2. **Depend on `@playwright/mcp` as a sibling server** — optional composition; its
   generic tools may be exposed through our server for exploratory agent work,
   pinned to a tested version.
3. **Use `playwright-core` directly (chosen)** — the replay engine and recorder use
   `playwright-core` with `connectOverCDP` (see ADR-001).

## Decision

- Depend on `playwright-core` (pinned minor version) directly.
- Keep the `BrowserProvider` interface so the browser layer is swappable.
- Optionally proxy/compose pinned `@playwright/mcp` tools later (Phase 8).
- Fork only if a spike proves an upstream feature is missing **and** a PR is not
  accepted; then keep a thin patch set with a documented upstream-sync procedure.

## Consequences

- We own the scenario DSL, storage, and admin panel end to end.
- Playwright/MCP SDK versions are pinned; upgrades are deliberate (roadmap §8.4).
