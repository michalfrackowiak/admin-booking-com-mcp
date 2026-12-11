# ADR-001: Browser strategy — CDP attach to a user-started Chrome with a dedicated profile

- Status: **Accepted**
- Date: 2026-12
- Deciders: Dr. Michal Frackowiak, code agent

## Context

admin.booking.com is bot-protected. The server must drive a browser that holds a
manually created, logged-in session (2FA included). Playwright MCP supports several
browser modes; see roadmap §2.2.

## Options considered

| Option | How | Assessment |
| --- | --- | --- |
| **CDP attach (chosen)** | User starts Chrome with `--remote-debugging-port` and a dedicated `--user-data-dir`; we `connectOverCDP` | Full control, session cookies persist on disk, the browser is a *normal* Chrome the user launched and logged into manually, so bot-protection fingerprinting has least cause to flag it |
| Persistent launch (Playwright launches the profile) | `launchPersistentContext` | Playwright-launched Chromium is commonly flagged; automation flags present at launch |
| Extension mode | "Playwright MCP Bridge" extension attaches to user's real Chrome | Good for login, but browser-level CDP commands (e.g. `Storage.getCookies`) reportedly fail (Playwright issue #40687) |
| Playwriter | User's Chrome via extension, can disconnect extension | Worth re-evaluating if CDP attach triggers challenges; adds moving parts |

## Decision

1. Default provider is **CDP attach** to a Chrome the user starts (or that our
   launcher helper starts for them) with:
   - a **dedicated `--user-data-dir`** (recent Chrome restricts remote debugging on
     the *default* profile), and
   - a fixed local `--remote-debugging-port`.
2. The `BrowserProvider` interface (packages/browser) isolates this decision so an
   extension-relay or persistent-launch provider can be added without touching
   callers.
3. Never depend on browser-level CDP commands that extension mode lacks; keep usage
   to page-level operations so a provider swap stays possible.

## Consequences

- Login/2FA is always manual and human-triggered; credentials are never stored.
- Session lifetime is governed by Booking.com, not us; the session health check
  (Phase 1) detects logged-out/challenge states and reports them.
- The spike script `scripts/spike/cdp-attach.mjs` must be run once against the live
  site by the user to validate the decision; results go in
  `docs/spikes/phase-0-notes.md`.
