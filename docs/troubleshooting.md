# Troubleshooting

## Browser / login

**`browser_status` says `not_attached`**
The MCP server or admin panel attaches on demand — the first call launches
Chrome with the dedicated automation profile
(`~/.admin-booking-com-mcp/chrome-profile`) and remote debugging port 9222. If
Chrome is already open with that profile but without the debug port, close it
and let the server relaunch it (`browser_open_login`).

**Chrome refuses to start / port already in use**
Another Chrome holds port 9222. Close it or change `chromeDebugPort` in
`~/.admin-booking-com-mcp/config.json` (also update nothing else — everything
reads the same config).

**`session: logged_out` although you logged in before**
Booking.com sessions expire (idle or device checks). Run `browser_open_login`
and log in again; the dedicated profile keeps cookies across restarts, so this
should be rare. `session: challenge` means a bot-protection check appeared —
solve it manually in the Chrome window, then re-check.

## Recording

**Recorded steps are missing**
The recorder captures click/fill/select/checkbox/Enter across frames. SPA
transitions that don't change the URL produce no navigate steps — add one
manually if the flow needs it. Keystrokes are merged per input (600 ms debounce).

**Replay fails with `E_LOCATOR_NOT_FOUND`**
The error lists every tried candidate. Re-record the failing step, or edit the
candidate list by hand (semantic candidates first — see docs/dsl.md). If the
page structure changed, prefer updating the role/label candidates rather than
the CSS path.

## Runs

**`E_RUN_CONFLICT`**
Only one run may be active. Cancel the active run (`run_control`) or wait.

**A run is stuck on a `confirm` step**
Confirm steps pause the run. Resume with `run_control` (action `resume`) or in
the admin panel; cancel aborts.

**Loop breaks after the first item with `E_LOCATOR_NOT_FOUND`**
If the loop body navigates away, make sure it navigates back, or restructure:
extract the list into a dataset first and loop over `valueRef` (see the
reference scenario).

## Exports

**`E_EXPORT_FAILED: Dataset … is empty or missing`**
The `export` step's `name` must match the `into` name of a preceding
`extractTable` (after template resolution).

**Where are my files?**
`~/.admin-booking-com-mcp/exports/` (configurable via `exportDir`), screenshots
under `exports/screenshots/<runId>/`.
