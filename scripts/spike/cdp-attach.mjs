// Phase 0 spike: attach Playwright to a user-started Chrome (dedicated profile,
// remote debugging) and verify we can reach admin.booking.com and report state.
//
// Usage:  node scripts/spike/cdp-attach.mjs [--launch]
//   --launch  start Chrome for you with the dedicated profile and debugging port,
//             then attach. Without the flag we try to attach to an already
//             running Chrome on port 9222.
//
// This script performs READ-ONLY navigation only. It never submits forms or
// mutates anything on the extranet.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright-core"));
} catch {
  console.error("playwright-core not installed yet — run `pnpm install` at the repo root first.");
  process.exit(1);
}

const PORT = 9222;
const PROFILE_DIR = join(homedir(), ".admin-booking-com-mcp", "chrome-profile");

function findChrome() {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
        ]
      : process.platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"];
  return candidates.find((p) => p && existsSync(p));
}

async function launchChrome() {
  const chrome = findChrome();
  if (!chrome) throw new Error("Chrome executable not found. Start Chrome manually with --remote-debugging-port=9222");
  mkdirSync(PROFILE_DIR, { recursive: true });
  const args = [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE_DIR}`,
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ];
  const child = spawn(chrome, args, { stdio: "ignore", detached: true });
  child.on("error", (e) => console.error("Failed to start Chrome:", e.message));
  // wait for the CDP endpoint
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Chrome did not expose the CDP endpoint on port " + PORT);
}

async function main() {
  if (process.argv.includes("--launch")) {
    console.log("Launching Chrome with dedicated profile:", PROFILE_DIR);
    await launchChrome();
  }
  console.log(`Connecting over CDP to http://127.0.0.1:${PORT} ...`);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  console.log("✓ attached. Browser version:", browser.version());

  const contexts = browser.contexts();
  console.log("contexts:", contexts.length);
  const context = contexts[0] ?? (await browser.newContext());

  // Open the extranet in a new page (read-only navigation).
  const page = await context.newPage();
  await page.goto("https://admin.booking.com", { waitUntil: "domcontentloaded", timeout: 45000 });
  console.log("url:", page.url());
  console.log("title:", await page.title());

  // Heuristic session-state report (login form present => logged out).
  const bodyText = (await page.locator("body").innerText({ timeout: 10000 })).slice(0, 2000);
  const looksLoggedIn = /inn(er)?|properties|dashboard|rate/i.test(bodyText) && !/sign in|log in/i.test(bodyText.slice(0, 300));
  console.log("heuristic session state:", looksLoggedIn ? "possibly-authenticated" : "login-or-challenge-expected");
  console.log("\nIf a login page appeared: log in manually (2FA included), then re-run this script");
  console.log("to confirm the session persists in the dedicated profile.");
  await page.close();
  await browser.close(); // detaches; does NOT close the user's Chrome
  console.log("\n✓ spike complete — record findings in docs/spikes/phase-0-notes.md");
}

main().catch((e) => {
  console.error("spike failed:", e.message);
  process.exit(1);
});
