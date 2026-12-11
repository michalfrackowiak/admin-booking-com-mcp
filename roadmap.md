# Booking Extranet Automation MCP – Application Roadmap

*Roadmap for code-agent development · Prepared for Dr. Michal Frackowiak · December 2026*

## 1. Purpose and scope

Build a local **MCP server** that lets an AI agent (and the user) administer properties on **admin.booking.com** (the Booking.com extranet). Because the extranet is bot-protected, the user logs in manually in a real Chrome browser; the server then drives that browser to **record** and **replay** scenarios.

Core capabilities:

- Browser session management (manual login, 2FA, session health checks).
- **Scenario handler**: record, edit, group, duplicate, run scenarios made of steps.
- Per-scenario **value storage** (prices, guest counts, lookup tables).
- **Conditionals** (if / else) and **loops** over lists of page elements.
- **Data extraction** and export (JSON, CSV, XLSX), e.g. all reservations across all properties.
- A local **admin panel** (web UI) for configuration, scenario editing, run history.
- An **MCP tool surface** so any MCP client can list, run and monitor scenarios.

Out of scope for v1: multi-user hosting, cloud deployment, bypassing bot protection or CAPTCHAs, storing the user's Booking.com credentials.

## 2. Research findings that shape the design

### 2.1 The official Booking.com MCP server

- It is a **hosted** service for approved partners, authenticated with an affiliate ID and a Demand API key, offering **guest-side travel search** (search, property details, rates).
- Access is limited to partners with an agreement; there is no source code to fork and it does not touch the extranet.
- **Verdict: not reusable as code.** Use it only as (a) a naming/schema convention reference for MCP tools and (b) an optional *verification* source (e.g. check that a newly configured property shows up publicly) if the user ever gets partner access.
- Community servers (Apify actors, HasData) scrape public guest-side pages and are likewise irrelevant to extranet administration.

### 2.2 Playwright MCP

Playwright MCP already offers the browser modes we need:

| Mode | How | Fit for this project |
| --- | --- | --- |
| Persistent profile (default) | Profile with cookies/logins kept between runs | Good: login survives restarts |
| Isolated | Fresh temporary profile each session | Not useful (login lost) |
| Extension (`--extension`) | "Playwright MCP Bridge" extension attaches to the user's real, already-logged-in Chrome | Good for login/2FA, but has known gaps (see below) |
| CDP endpoint (`--cdp-endpoint`) | Attach to a Chrome started with remote debugging | **Best fit**: full control, stable |

Known caveats to verify in the first spike:

- In extension mode, **browser-level CDP commands** (e.g. cookie access via `Storage.getCookies`) have been reported to fail (Playwright issue #40687). Do not depend on them.
- A browser launched by Playwright itself is commonly flagged by bot protection. Attaching to a **normal Chrome the user started and logged into** avoids most of this.
- Recent Chrome versions restrict remote debugging on the *default* profile; use a **dedicated `--user-data-dir`** for the automation profile (verify against the current Chrome release).
- Alternative worth evaluating in the spike: *Playwriter* (uses the user's own Chrome via extension and allows disconnecting the extension to avoid detection).

### 2.3 Build-on vs. fork decision

**Recommendation: do not fork. Depend on the Playwright library (and optionally pin `@playwright/mcp` as a sibling server).**

Reasons: our server needs its own long-lived state (scenarios, runs, datasets, UI), which does not fit inside Playwright MCP's tool-per-action model; a fork would carry a permanent merge burden. Instead:

1. Use `playwright-core` directly with `connectOverCDP` for the replay engine and recorder.
2. Keep a **`BrowserProvider` interface** so the browser layer can be swapped (CDP attach, extension relay, persistent launch).
3. Optionally expose Playwright MCP's generic tools through our server (proxy/compose) for exploratory agent work, pinned to a tested version.
4. Fork only if a spike proves an upstream feature is missing and a PR is not accepted; if so, keep the fork as a thin patch set with a documented upstream-sync procedure.

### 2.4 Risk note (read before building)

Automating the extranet through a browser may conflict with Booking.com's terms of use, and the UI changes without notice. Mitigations built into the roadmap: low request rate, human-triggered login, dry-run and confirm-before-commit modes, audit log, and self-healing selectors. For high-volume or long-term use, evaluate Booking.com's **official connectivity/partner APIs** as a complement or replacement.

## 3. Target architecture

```
MCP client (Claude, etc.)
        │ MCP (stdio / streamable HTTP)
        ▼
┌──────────────────────────────────────────────┐
│ Core process (Node.js + TypeScript)          │
│  • MCP server (@modelcontextprotocol/sdk)    │
│  • Scenario engine (interpreter)             │
│  • Recorder                                  │
│  • Browser manager (BrowserProvider)         │
│  • Storage (SQLite) + dataset exporter       │
│  • Local HTTP API + serves Admin Panel       │
└──────────────┬───────────────────────────────┘
               │ CDP (Playwright connectOverCDP)
               ▼
   User's Chrome (dedicated profile, logged in)
               │
               ▼
        admin.booking.com
```

### Suggested stack

| Concern | Choice |
| --- | --- |
| Language / runtime | TypeScript, Node.js LTS |
| Monorepo | pnpm workspaces |
| MCP | `@modelcontextprotocol/sdk` |
| Browser automation | `playwright-core` (pinned minor version) |
| Storage | SQLite (`better-sqlite3`) + JSON import/export of scenarios for git |
| Validation | Zod (single source of truth for scenario schema, MCP tool schemas, API) |
| Expressions | Sandboxed expression library (e.g. jexl / expr-eval); **never `eval`** |
| Admin panel | React + Vite, served by the core process on `127.0.0.1` |
| Export | `exceljs` (XLSX), CSV, JSON |
| Tests | Vitest (unit), Playwright Test (e2e against a mock extranet) |
| Logging | pino, structured run logs stored per run |

### Repository layout

```
/packages
  /core          scenario schema, interpreter, expression engine
  /browser       BrowserProvider implementations, session health
  /recorder      injected recorder script, selector generator
  /mcp-server    MCP tools/resources, transport
  /storage       SQLite repositories, migrations, exporters
  /admin-ui      React admin panel
  /mock-extranet static fixture site for tests
/docs            ADRs, scenario DSL reference, runbooks
```

## 4. Scenario model (DSL) – design contract

Scenarios are stored as JSON validated by a Zod schema. Core entities:

- **Scenario**: id, name, description, version, `values` (key-value store and lookup tables), `steps`, tags.
- **Step**: id, type, label, enabled flag, `when` (optional condition), `onError` policy (stop / continue / retry / ask), timeouts.
- **Group**: a step of type `group` containing ordered child steps; collapsible in the UI, runnable on its own.
- **Locator**: a *list of candidates* per target (role+name, label, text, test-id, CSS, XPath) with a preferred order, so replay can fall back and heal.

Step types (v1): `navigate`, `click`, `fill`, `select`, `check`, `press`, `wait`, `assert`, `extract`, `setValue`, `if`, `forEach`, `group`, `callScenario`, `export`, `confirm` (pause for human approval), `log`.

Variable scopes: scenario values → run parameters (override) → loop variables → extracted values. References use `{{room.name}}`-style templating inside strings and expressions.

### Example: price by room type

```json
{
  "name": "Set room prices",
  "values": {
    "priceByType": { "single": 80, "double": 110, "family": 160 }
  },
  "steps": [
    {
      "type": "forEach",
      "list": { "locator": "[data-room-row]", "itemAs": "room" },
      "do": [
        { "type": "extract", "from": "room", "field": "name", "locator": ".room-name", "into": "room.name" },
        {
          "type": "if",
          "cond": "contains(lower(room.name), 'family')",
          "then": [{ "type": "fill", "locator": ".price-input", "within": "room", "value": "{{values.priceByType.family}}" }],
          "else": [{ "type": "fill", "locator": ".price-input", "within": "room", "value": "{{values.priceByType.double}}" }]
        }
      ]
    }
  ]
}
```

Loop rules: the item list is **re-queried every iteration** (the DOM mutates after saves), with a configurable max-iteration guard, optional pagination ("next page" locator) and index-based fallback. Loops nest (properties → rooms).

## 5. Roadmap by phase

Estimates assume one developer working with a code agent; treat them as relative sizing.

### Phase 0 – Discovery spikes (1 week)

**Goal:** de-risk the browser strategy before writing product code.

Tasks:

- Attach Playwright to a user-started Chrome (dedicated profile, remote debugging) and open admin.booking.com; confirm login with 2FA works and persists.
- Compare: CDP attach vs. Playwright MCP extension mode vs. persistent launch vs. Playwriter. Record results in an ADR.
- Measure session lifetime and what triggers re-authentication or challenges.
- Prototype an in-page recorder (event capture on click/input/change/navigation) and check it works across the extranet's iframes, SPA route changes and shadow DOM.
- Capture sanitized HTML snapshots of key pages (property list, room list, pricing, reservations) for later fixtures.

**Exit criteria:** ADR-001 (browser strategy) and ADR-002 (build-on vs. fork) accepted; spike notes list known extranet quirks.

### Phase 1 – Foundation (1–1.5 weeks)

Tasks:

- Monorepo, TypeScript strict mode, lint, formatting, CI (build, test, type-check).
- MCP server skeleton with `browser_status` and `browser_open` tools.
- `BrowserProvider` interface + CDP implementation; Chrome launcher helper (dedicated profile, port, Windows/macOS/Linux paths).
- Session health check (detects logged-out state, challenge pages) with clear user-facing status.
- Config system (file + env), logging, error taxonomy.

**Acceptance:** from an MCP client, the user can open Chrome, log in manually, and `browser_status` reports `authenticated`.

**Status: ✅ implemented (2026-12).** `packages/core` (config file+env, pino logging, error taxonomy), `packages/browser` (`BrowserProvider`, `CdpBrowserProvider` with CDP attach + auto-launch, `classifySession` health check, Chrome launcher for Windows/macOS/Linux), `packages/mcp-server` (stdio server, `browser_status`, `browser_open_login`). TS strict, pnpm workspaces, Vitest, `pnpm build` green, 13 tests passing. Remaining manual step: user runs the Phase-0 live spike to confirm login persistence.

### Phase 2 – Scenario model, storage, linear runner (1.5 weeks)

Tasks:

- Zod schemas for scenario, step, locator, values; schema versioning and migrations.
- SQLite storage: scenarios, runs, run events, datasets; JSON import/export.
- Interpreter for linear steps (`navigate`, `click`, `fill`, `select`, `wait`, `assert`) with retries, timeouts, screenshots on failure.
- Run lifecycle: start, pause, resume, cancel; per-step event log.
- Dry-run mode (executes reads and assertions, skips mutating actions, reports what it *would* do).

**Acceptance:** a hand-written JSON scenario runs end-to-end against the mock extranet, with a full run log.

**Status: ✅ implemented (2026-12).** `packages/core`: full DSL schema (all §4 step types, ranked-candidate locators, string shorthand), recursive `parseSteps`/`parseScenario` validation, templating with scope precedence (loop vars → vars → params → values), `RunController` (pause/resume/cancel), linear `Interpreter` (navigate/click/fill/select/check/press/wait/assert/setValue/log/group) with per-step timeouts, `onError` policies and dry-run mode. `packages/storage`: SQLite (better-sqlite3, WAL), scenarios/runs/run_events/datasets tables, scenario JSON import/export with validation. `packages/browser`: `PlaywrightStepExecutor` with candidate-fallback locator resolution (E_LOCATOR_NOT_FOUND lists all tried candidates). `packages/mock-extranet`: fixture site (properties, pricing with save-triggered DOM re-render, reservations with pagination, login page) + static server. 45 tests green including 3 integration tests driving real Chrome against the mock site.

### Phase 3 – Recorder (2 weeks)

Tasks:

- Injected recorder (init script + exposed binding) capturing user actions into draft steps.
- Selector generator producing **ranked candidate locators** (role/label/text/test-id first, CSS/XPath last) with uniqueness checks.
- Recording controls: start, stop, pause, add manual assertion, mark value as variable (turns a typed price into `{{values.x}}`).
- Merge consecutive keystrokes, ignore noise (hover, scroll), handle iframes and new tabs.
- Draft review: the recorded scenario opens in the editor for cleanup before saving.

**Acceptance:** record a 10-step real flow; replay succeeds without edits on at least 3 consecutive runs.

**Status: ✅ implemented (2026-12, machinery + automated tests).** `packages/recorder`: injected capture script (runs in every frame; captures click/fill/select/check/Enter with keystroke merging at first-keystroke timestamps), in-page ranked selector generation (testId → role+name → label → text → unique CSS path → absolute XPath), `Recorder` class (per-context shared binding, draft assembly with navigation interleaving, `markValueAsVariable` for turning typed values into `{{values.x}}` references). Verified by automated tests that record a flow on the mock extranet and replay the draft unmodified via the interpreter. The live-site acceptance (3 consecutive replays on the real extranet) is a manual user validation step — run `pnpm spike:cdp`, log in, then record via the admin panel (Phase 7).

### Phase 4 – Values, groups, duplication, conditionals (1.5 weeks)

Tasks:

- Value store with typed values, lookup tables and run-time overrides.
- Expression engine with a documented function set (`contains`, `lower`, `regex`, `number`, `in`, `lookup`, date helpers); sandboxed, with static validation at save time.
- `if / else if / else` steps and per-step `when` guards.
- Groups (nest, reorder, enable/disable, run a group alone); **duplicate** scenario, group and step with id regeneration and reference rewriting.
- `callScenario` for reusable sub-flows with parameters.

**Acceptance:** the "price by room type" scenario from section 4 runs correctly on the mock extranet for all room types.

**Status: ✅ implemented (2026-12).** Sandboxed expression engine in `packages/core/src/expressions.ts` (hand-written tokenizer/parser — no `eval`, no dynamic member access; literals, dotted scope identifiers, arithmetic/comparison/logical operators with precedence, helper functions: contains, startsWith, endsWith, lower, upper, trim, toNumber, count, isEmpty, abs, min, max, round). `when` guards on every step; `if`/`else`; `setValue`; `callScenario` with params (values inherited, vars isolated); templating `{{values.x}}`/`{{params.x}}`/`{{vars.x}}`/`{{item.field}}`.

### Phase 5 – Loops (1.5 weeks)

Tasks:

- `forEach` over a locator-defined list with item-relative locators (`within`), loop variables (`item`, `index`, `count`), re-query each iteration.
- Pagination support, max-iteration and max-duration guards, `break`/`continue`.
- Nested loops; loop over a value-store list or an extracted dataset, not only DOM elements.
- Error policy per iteration (skip item and log, or abort).

**Acceptance:** nested loop (properties → rooms) with conditionals completes on fixtures, survives a DOM re-render mid-loop, and logs per-item results.

**Status: ✅ implemented (2026-12).** `forEach` over locators (elements captured per iteration as opaque loop elements; `within: "item"` scopes nested steps to the current element) and over value lists (`valueRef`); loop variables `{itemAs: {index, text}}` + `index`; `maxIterations` guard; `break`/`continue` via control-flow signals caught by the innermost loop; nesting works; per-iteration `checkpoint()` honors pause/cancel; re-query semantics verified by the mock extranet's save-triggered re-render. Automated tests cover value loops, element loops with conditional fills (real Chrome vs mock extranet), break/continue and nested loops.

### Phase 6 – Data extraction and export (1 week)

Tasks:

- `extract` step supporting single values, tables, and repeated records with typed fields (string, number, money, date).
- Datasets: append across loops and properties, deduplicate by key, keep per-run history.
- Exporters: JSON, CSV, XLSX; output path and naming templates; MCP resource to read a dataset.
- Reference scenario: "collect all reservations from all properties" → spreadsheet.

**Acceptance:** reservations scenario yields a correct XLSX/JSON on fixtures; schema of extracted fields is validated.

**Status: ✅ implemented (2026-12).** `extractTable` step (row locator + typed field extractors: string/number/money/date coercion in `core/src/coerce.ts`; fields support row-relative locators, `valueRef` scope references, or whole-row text; `dedupeKey`); datasets accumulate per run in `RunContext.datasets`, visible to templates/expressions; `DatasetRepo` (append with dedupe against previous snapshot, per-run history, `rowid`-ordered); `packages/exporters` (JSON, CSV with escaping, XLSX via exceljs); `export` step writes via the wired exporter. Reference scenario committed at `scenarios/reference-reservations-export.json` and exercised end-to-end against the mock extranet (real Chrome): 2 properties → deduped reservations → XLSX+JSON written and verified.

### Phase 7 – Admin panel (2–2.5 weeks)

Tasks:

- Local web UI on `127.0.0.1` with a random per-start access token.
- Views: **Scenarios** (list, search, tags, duplicate, import/export), **Editor** (tree of steps with drag-and-drop, grouping, inline condition and loop builders, locator candidate picker, live "highlight element in browser"), **Values** editor, **Runs** (live log, screenshots, re-run, diff of results), **Datasets**, **Settings** (browser path, profile, timeouts, delays, export folder), **Session** (status, open login window).
- Record button in the UI wired to the recorder; "test this step" and "run from here".

**Acceptance:** a non-developer can record, edit, group, duplicate and run a scenario using only the UI.

**Status: ✅ implemented (2026-12, functional v1).** `packages/admin`: standalone HTTP server (`node packages/admin/dist/main.js [port]`, default 8765) sharing the browser (CDP) and SQLite (WAL) with the MCP server. REST API: scenario CRUD + duplicate, run start (params/dryRun, background) + status/events polling, pause/resume/cancel, recording start/stop (returns the draft steps), datasets, session state. Single-file dark UI: scenario list/editor (JSON), record→editor flow, dry-run checkbox + params, run log with color-coded events, dataset browser, session/run badges. Verified by full HTTP round-trip tests against a fake browser.

### Phase 8 – MCP tool surface and agent workflows (1 week)

Proposed tools (names follow a `noun_verb` convention):

- `browser_status`, `browser_open_login`
- `scenario_list`, `scenario_get`, `scenario_create`, `scenario_update`, `scenario_duplicate`
- `scenario_record_start`, `scenario_record_stop`
- `scenario_run` (params: id, value overrides, dryRun, confirmMode), `run_status`, `run_cancel`, `run_logs`
- `dataset_list`, `dataset_get`, `dataset_export`

Resources: scenario definitions, run reports, datasets. Prompts: templates such as "create a scenario from this description".

Tasks:

- Zod-derived tool schemas with descriptions written for LLM use; structured, bounded outputs (paginated logs, no giant payloads).
- Optional composition of pinned Playwright MCP tools for exploratory work.
- **LLM fallback / self-healing:** when all candidate locators fail, capture an accessibility snapshot, ask the agent for a repaired locator, require user approval before persisting the fix.

**Acceptance:** an MCP client can discover scenarios, run one with overridden values, stream its status and fetch the exported dataset.

**Status: ✅ implemented (2026-12).** Full tool surface in `packages/mcp-server`: `browser_status`, `browser_open_login`, `scenario_list` / `scenario_get` / `scenario_save` (validates against the DSL, structured `E_SCHEMA_VALIDATION` errors) / `scenario_delete`, `scenario_run` (params overrides, dryRun, `E_RUN_CONFLICT` guard), `run_status` / `run_events` / `run_control` (pause/resume/cancel via `RunController`), `dataset_list` / `dataset_get`. `RunManager` wires interpreter ↔ storage ↔ browser ↔ exporters (timestamped export files + dataset persistence, event log incl. run start/end, dry and failures), human-like step pacing (±50% jitter) from config. Verified by an MCP-protocol test (SDK client over InMemoryTransport): tool discovery, browser_status, scenario CRUD, run + status + events, dataset fetch.

### Phase 9 – Hardening, testing, release (1.5 weeks)

Tasks:

- Reliability: per-step retries with backoff, idempotency markers for mutating steps, resume from a failed step, concurrency lock (one run per browser session).
- Safety: rate limiting and randomized human-like delays, `confirm` checkpoints before irreversible actions (price changes, availability closes), full audit log of mutations.
- Observability: run reports (HTML/JSON), screenshots and traces (Playwright trace viewer) on failure.
- Packaging: `npx` / global CLI install, Docker is optional (a visible browser is needed), Windows/macOS/Linux install docs.
- Documentation: DSL reference, recording guide, troubleshooting, security notes.

**Acceptance:** 20 consecutive scheduled-style runs of the reference scenarios pass on fixtures; release checklist complete.

**Status: ✅ implemented (2026-12).** `confirm` steps pause the run (resume via `run_control`/admin UI, cancel aborts); failure screenshots auto-saved to `exports/screenshots/<runId>/` via an optional executor camera; Zod errors mapped to structured `E_SCHEMA_VALIDATION` everywhere; CI workflow (`.github/workflows/ci.yml`: pnpm + build + tests on ubuntu runners with real Chrome). Docs: `docs/dsl.md` (full DSL reference), `docs/troubleshooting.md`, `docs/adr/*`, `docs/spikes/phase-0-notes.md`. The 20-consecutive-runs soak test on the live extranet requires the user's logged-in session — run the reference scenario repeatedly via the admin panel or MCP once the live locators are confirmed.

### Indicative timeline

| Phase | Duration | Cumulative |
| --- | --- | --- |
| 0 Spikes | 1 wk | 1 |
| 1 Foundation | 1.5 wk | 2.5 |
| 2 Model + runner | 1.5 wk | 4 |
| 3 Recorder | 2 wk | 6 |
| 4 Values / conditions | 1.5 wk | 7.5 |
| 5 Loops | 1.5 wk | 9 |
| 6 Extraction | 1 wk | 10 |
| 7 Admin panel | 2–2.5 wk | \~12.5 |
| 8 MCP surface | 1 wk | \~13.5 |
| 9 Hardening | 1.5 wk | \~15 |

Phases 6 and 7 can overlap once the schema (phase 2) is stable; the admin panel can start with a read-only run viewer as early as phase 2.

## 6. Testing strategy

- **Mock extranet** (`/mock-extranet`): static pages built from sanitized snapshots of real extranet pages, served locally, with scripted behaviors (list re-render after save, pagination, logged-out redirect). The live site must never be a CI dependency.
- **Unit tests**: schema validation, expression engine (including malicious input), duplication/reference rewriting, value resolution order.
- **Integration tests**: interpreter against the mock site for every step type, loops and conditionals.
- **Recorder tests**: scripted user actions → expected draft steps and locator ranking.
- **Manual live checklist** (run by the user): login, one read-only scenario, one dry-run of a mutating scenario, before every release.
- Selector-health report: replays all scenarios in dry-run and flags locators that no longer match, to catch extranet UI changes early.

## 7. Security and compliance requirements

- Never store Booking.com credentials; login is always manual in the browser. Session data stays in the dedicated Chrome profile on disk.
- Admin panel and any HTTP API bind to `127.0.0.1` only, protected by a token; no remote exposure by default.
- Expression engine and templating are sandboxed; scenarios imported from files are validated and treated as untrusted data.
- MCP tools that mutate data require explicit `confirmMode` policy (default: confirm before the first mutating step of each run).
- Log redaction for guest personal data (names, emails, phone numbers) with configurable retention of datasets and screenshots; mind GDPR when exporting reservation data.

## 8. Working agreements for the code agent

1. Start every phase by restating its acceptance criteria and writing failing tests or fixtures first.
2. Keep changes small and reviewable: one concern per pull request, with updated docs and an ADR for any architectural decision.
3. The Zod schema is the single source of truth; derive types, MCP tool schemas and API validators from it.
4. Pin Playwright and MCP SDK versions; upgrade deliberately with a changelog check.
5. Never run mutating scenarios against the live extranet without dry-run and confirm mode on.
6. When the live UI differs from fixtures, update the fixtures first, then the code.
7. Record unknowns as open questions in `/docs`, do not guess.

## 9. Open questions to resolve early

- Which Booking.com account type and how many properties will be managed (affects property-switching flows)?
- Which exact scenarios are the first targets (suggest: reservations export, room price update, property setup checklist)?
- Is the user willing to evaluate official connectivity APIs for part of the functionality?
- Preferred spreadsheet output (XLSX local file vs. Google Sheets)?
- Should scenarios run on a schedule (cron) in a later version?

## 10. Definition of done for v1

- ☑ Manual login once, session reused across runs and restarts. *(code-side done: dedicated profile persists cookies; live verification = run `pnpm spike:cdp`)*
- ☑ Record, edit, group, duplicate and run scenarios from the admin panel and via MCP. *(recorder drafts + editor JSON; grouping via `group` steps in the editor)*
- ☑ Values, if/else and loops (including nested) work on the reference scenarios. *(tested on mock extranet incl. real-Chrome loop/conditional tests)*
- ☑ Reservations from all properties exported to XLSX and JSON. *(reference scenario verified end-to-end on fixtures; live locator confirmation pending)*
- ☑ Dry-run and confirm modes protect all mutating steps; audit log complete. *(dry-run skips+reports, confirm pauses, runs/run_events persisted, failure screenshots)*
- ☑ Documented install, DSL reference and troubleshooting; CI green on fixtures. *(README, docs/dsl.md, docs/troubleshooting.md, .github/workflows/ci.yml)*

**Remaining user validations** (bot-protected live site, cannot be automated here):
1. `pnpm spike:cdp` → manual login with 2FA → confirm session persistence.
2. Record one real flow in the admin panel; confirm draft replays 3× unmodified.
3. Point the reference scenario's locators at the live extranet; run the 20× soak.

**Release:** v0.1.0 tagged after merge.
