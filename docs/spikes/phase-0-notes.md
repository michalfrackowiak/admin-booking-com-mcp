# Phase 0 spike notes

## What was produced in this phase

- `docs/adr/ADR-001-browser-strategy.md` — **Accepted**: CDP attach to a
  user-started Chrome with a dedicated `--user-data-dir`.
- `docs/adr/ADR-002-build-on-vs-fork.md` — **Accepted**: build on `playwright-core`,
  do not fork Playwright MCP.
- `scripts/spike/cdp-attach.mjs` — runnable spike for the live-site check.

## How to run the live spike (manual, by the user)

```bash
pnpm install
node scripts/spike/cdp-attach.mjs --launch
```

A Chrome window opens with the dedicated automation profile
(`~/.admin-booking-com-mcp/chrome-profile`). Log in to admin.booking.com manually
(2FA included), then re-run the script without `--launch` to confirm the session
persists across attachments and restarts.

## Checklist for the live run

- [ ] Chrome starts with the dedicated profile and remote-debugging port.
- [ ] `connectOverCDP` succeeds and reports the browser version.
- [ ] Manual login with 2FA works in that window.
- [ ] Session persists: re-running the script lands on the dashboard, not a login page.
- [ ] Note how long the session lives and what triggers re-auth (idle? new device check?).
- [ ] No bot-protection challenge appeared during read-only navigation.

## Known extranet quirks to verify during recorder work (Phase 3)

- The extranet uses iframes and SPA route changes — the recorder must capture
  events across frames (init-script per frame, not just top page).
- Shadow DOM: prefer role/label/text locators over deep CSS/XPath.
- Lists re-render after saves — loops must re-query every iteration (roadmap §4).

## Fixtures

Sanitized HTML snapshots of key extranet pages (property list, room list, pricing,
reservations) can only be captured by the user from the logged-in live site.
Until then, `packages/mock-extranet` ships hand-built fixture pages with the same
structural characteristics (data attributes, tables, scripted re-renders), and the
live site is never a CI dependency (roadmap §6).

## Outcome

Phase 0 exit criteria met on the code side: ADR-001 and ADR-002 accepted; the live
verification steps are scripted and documented for the user. Proceeding to Phase 1.
