import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { AppError, type Config } from "@abm/core";

/** Candidate Chrome executable paths per platform. */
export function chromeCandidates(): string[] {
  switch (process.platform) {
    case "win32":
      return [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        join(process.env["LOCALAPPDATA"] ?? "", "Google\\Chrome\\Application\\chrome.exe"),
      ].filter((p) => p && p.length > 0);
    case "darwin":
      return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
    default:
      return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"];
  }
}

export function findChrome(config: Pick<Config, "chromePath">): string {
  if (config.chromePath) {
    if (!existsSync(config.chromePath)) {
      throw new AppError("E_BROWSER_LAUNCH_FAILED", `chromePath does not exist: ${config.chromePath}`);
    }
    return config.chromePath;
  }
  const found = chromeCandidates().find((p) => p && existsSync(p));
  if (!found) {
    throw new AppError(
      "E_BROWSER_LAUNCH_FAILED",
      "Chrome not found. Set chromePath in ~/.admin-booking-com-mcp/config.json or BOOKING_MCP_CHROME_PATH.",
    );
  }
  return found;
}

/**
 * Start Chrome detached with the dedicated automation profile and remote
 * debugging (ADR-001). Never uses the user's default profile.
 */
export function launchChromeDetached(
  config: Pick<Config, "chromePath" | "chromeProfileDir" | "chromeDebugPort">,
): void {
  const exe = findChrome(config);
  const args = [
    `--remote-debugging-port=${config.chromeDebugPort}`,
    `--user-data-dir=${config.chromeProfileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ];
  const child = spawn(exe, args, { stdio: "ignore", detached: true });
  child.on("error", (e) => {
    throw new AppError("E_BROWSER_LAUNCH_FAILED", `Failed to start Chrome: ${e.message}`);
  });
  child.unref();
}

/** Wait until the CDP endpoint answers on the configured port. */
export async function waitForCdpEndpoint(port: number, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch {
      // endpoint not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new AppError("E_BROWSER_ATTACH_FAILED", `CDP endpoint on port ${port} did not come up in ${timeoutMs}ms`);
}
