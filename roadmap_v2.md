# Booking Extranet Automation MCP — Roadmap v2

*Follow-up to roadmap.md (v1, completed as v0.1.0) · Prepared for Dr. Michal Frackowiak · December 2026*

## 0. Review of the current application (basis for this roadmap)

What v1 does well: validated scenario DSL with ranked-candidate locators, sandboxed
expressions, loops/conditionals, typed extraction with dedupe, XLSX/CSV/JSON
exports, CDP-attached manual-login browser model, full MCP tool surface, working
admin panel, 101 tests incl. real-Chrome integration on the mock extranet, CI green.

Weaknesses found in review (drives the phases below):

| # | Finding | Severity |
| --- | --- | --- |
| R1 | **Replay only searches the main frame.** The real extranet renders content inside iframes; the recorder captures candidates from any frame, but the executor resolves them only against the main page. Recorded iframe flows will not replay. | Critical |
| R2 | `onError: "retry"` is accepted by the schema but not implemented (behaves like `stop`). | High |
| R3 | Steps without explicit ids get none — event log rows can't be correlated to a step after edits. | Medium |
| R4 | No cross-process run lock: the MCP server and the admin panel each enforce "one run" in their own process only; starting runs from both can interleave on the same page. | High |
| R5 | Unbounded data growth: runs, events, datasets, failure screenshots are never purged. | Medium |
| R6 | `dbPath` parent directory is not created automatically (exportDir is). | Low |
| R7 | `scenario_run` blocks until the run finishes — long runs can time out MCP clients; no async start + wait pattern. | Medium |
| R8 | Session state is checked only on demand; a mid-run logout produces confusing locator failures instead of a clear `E_SESSION_LOGGED_OUT`. | High |
| R9 | Admin UI: step editing is raw JSON only (no add/remove/reorder/group), no values editor, no run history view, no dataset download (only latest snapshot), "Open login" had no working endpoint (fixed in v2 phase 3). | Medium |
| R10 | Recorder `stop()` presses a no-op key to flush typing — unreliable; fill flush on blur not guaranteed. | Low |
| R11 | No install documentation / packaging for non-developers; no release automation (notes on tag). | Medium |
| R12 | No scheduling, no run notifications (v1 explicitly deferred). | Enhancement |
| R13 | Secrets: `fill` steps support `secret: true` but nothing masks values in any UI/log; scenario JSON stores secrets in plaintext. | Medium |
| R14 | No MCP resources/prompts; datasets reachable only via tools. | Enhancement |

## 1. Goals

1. Make replay **reliable on the real extranet** (frames, retries, session watchdog).
2. Make concurrent use **safe** (cross-process run lock, async runs).
3. Make the admin panel a real editor, not a JSON textarea.
4. Add the v1 wish-list features that need no new credentials (scheduler,
   notifications, packaging), feature-flag those that do (Google Sheets).

## 2. Phases

### Phase V2-1 — Correctness & robustness (backend) — P0

Tasks (each with subtasks):

- **Frame-aware replay (R1)** — done
  - [x] Executor resolution tries main frame first, then every other frame of the page
  - [x] `within: LoopElement` keeps working across frames (locator already frame-bound)
  - [x] Fixture page with iframe content (`framed-pricing.html`) + integration test
  - [x] Frame disambiguation: prefer the frame where the candidate is unique
- **Retry policy (R2)** — done
  - [x] `onError: "retry"` → up to 3 attempts, linear backoff (500 ms × attempt)
  - [x] Retry events in the run log (`attempt: n`); failure after last attempt fails the step
  - [x] Tests for retry-then-succeed and retry-exhausted
- **Step identity (R3)** — done
  - [x] Auto-assign stable ids at parse time (`s1`, nested `s1.2`) when absent
  - [x] Run events always carry the effective step id
- **Cross-process run lock (R4)** — done
  - [x] `run_locks` table + `RunLock.acquire/release` in `packages/storage`
  - [x] Stale locks (>2 h) reported and overridable via `force` option
  - [x] RunManager acquires the lock before starting; both processes honor it
- **Data retention (R5)** — done
  - [x] `purgeOldData(db, {maxAgeDays})`: runs + events older than N days (default 30)
  - [x] Screenshot dir pruning (keep newest 200) on server start
  - [x] Config keys `retentionDays`, `maxScreenshots` (0 = keep all)
- **Misc fixes (R6, R10)** — done
  - [x] Create `dbPath` parent directory in `Database` constructor
  - [x] Recorder `stop()` flushes pending input via `blur` evaluation instead of a key press
  - [x] Fixed 2000 ms text timeout in `PlaywrightLoopElement` → configurable via step timeout

**Acceptance:** integration test records a flow inside an iframe and replays it
unmodified; retry and run-lock unit tests pass; no schema changes break v1 scenarios.

### Phase V2-2 — Session watchdog & async runs (backend) — P1

- **Session watchdog (R8)** — done
  - [x] Re-check session state every 10 steps and before mutating steps
  - [x] `logged_out` / `challenge` mid-run → pause run, emit `E_SESSION_LOGGED_OUT` event
  - [x] Resume continues after the user logs back in
- **Async runs (R7)** — done
  - [x] `scenario_run` gains `wait: true` default; `wait: false` returns `{runId}` immediately
  - [x] New `run_wait` tool (poll until terminal status or timeout)
- **MCP resources & prompts (R14)** — done
  - [x] Resource `scenarios://` (list), `scenarios://{id}`, `datasets://{name}`
  - [x] Prompt `run-scenario` (guided params/dry-run flow)

**Acceptance:** an MCP client can start a run without blocking, wait on it, and
read datasets as resources; a simulated logout pauses the run with a clear event.

### Phase V2-3 — Admin UI as a real editor — P1

- **Step editor (R9)** — done
  - [x] Step list view (type icon, label, guard, error policy) with reorder ↑↓, duplicate, delete
  - [x] Add-step menu (action/assert/control-flow); group selected steps; ungroup
  - [x] Per-step form editing for common fields; advanced fields stay in JSON mode
  - [x] Live validation errors from `parseScenario` surfaced per step
- **Values editor** — done
  - [x] Form-based values editing (key/value rows, nested objects via JSON-on-demand)
- **Runs & datasets views** — done
  - [x] Run history list (status, scenario, duration) + detail (events, screenshots)
  - [x] Dataset table rendering + CSV/XLSX download buttons (both formats)
- **Recorder UX (R10)** — done
  - [x] Recording indicator; draft lands in editor pre-filled with id/name/timestamp
  - [x] "Record additional steps onto scenario" (append mode)

**Acceptance:** a non-developer can record, restructure (reorder/group), parametrize
and run a scenario without touching raw JSON.

### Phase V2-4 — Scheduler & notifications — P2

- **Scheduler**
  - [ ] `schedules` table (scenario id, interval/cron-lite `HH:MM` daily, enabled)
  - [ ] Scheduler loop in the admin process; honors the run lock; run history as usual
  - [ ] MCP/admin UI management of schedules
- **Notifications (R12)**
  - [ ] Generic webhook on run completion/failure (URL in config; signed payload)
  - [ ] Optional email via SMTP config (off by default)

**Acceptance:** a schedule fires a scenario run on fixtures unattended; a webhook
receives the run summary.

### Phase V2-5 — Packaging, install & release — P2

- **Install experience (R11)**
  - [ ] `INSTALL.md` for non-developers (Node install, clone, `pnpm i && build`, MCP client registration, admin panel autostart)
  - [ ] npm bin shims work locally (`npx admin-booking-admin`)
  - [ ] Optional Windows shortcut/autostart script
- **Release automation**
  - [ ] GitHub Release workflow on tag (notes from merged PRs, artifacts zip)
  - [ ] Version bump checklist

**Acceptance:** a fresh Windows machine can go from zero to a running MCP server +
admin panel using only INSTALL.md.

### Phase V2-6 — New features — P3

- **Secrets (R13)**
  - [ ] Secret store in the local config (OS keyring via `keytar`-style or encrypted file)
  - [ ] `secretRef` values in scenarios; masked in editor/logs/exports
- **Google Sheets export** (feature-flagged, needs service account credentials)
- **Scenario import/export via UI** (file upload/download, git-friendly)
- **Run diff view** (compare two runs of the same scenario)
- **Report emails** after scheduled runs (summary + link to XLSX)

## 3. Out of scope for v2

- Official Booking.com connectivity APIs (still worth evaluating separately)
- Multi-user/auth on the admin panel (localhost-only, documented)
- Cloud deployment

## 4. Sequencing & workflow

Same as v1: each phase on a feature branch, tests first/with code, update this
roadmap with status, merge to main, push; CI must stay green.
