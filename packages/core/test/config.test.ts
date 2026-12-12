import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { AppError } from "../src/errors.js";

describe("loadConfig", () => {
  it("applies defaults", () => {
    const cfg = loadConfig({ chromeDebugPort: 9223 });
    expect(cfg.chromeDebugPort).toBe(9223);
    expect(cfg.extranetBaseUrl).toBe("https://admin.booking.com");
    expect(cfg.logLevel).toBe("info");
  });

  // Roadmap_v2 R5: retention defaults — 30 days of runs, newest 200 screenshots.
  it("defaults retention to 30 days and 200 screenshots", () => {
    const cfg = loadConfig();
    expect(cfg.retentionDays).toBe(30);
    expect(cfg.maxScreenshots).toBe(200);
    expect(loadConfig({ retentionDays: 0, maxScreenshots: 0 })).toMatchObject({
      retentionDays: 0, // 0 = keep all
      maxScreenshots: 0,
    });
  });

  it("rejects out-of-range port", () => {
    expect(() => loadConfig({ chromeDebugPort: 80 })).toThrow(AppError);
  });

  it("reads numeric env overrides", () => {
    const prev = process.env["BOOKING_MCP_STEP_TIMEOUT_MS"];
    process.env["BOOKING_MCP_STEP_TIMEOUT_MS"] = "45000";
    try {
      expect(loadConfig().stepTimeoutMs).toBe(45_000);
    } finally {
      if (prev === undefined) delete process.env["BOOKING_MCP_STEP_TIMEOUT_MS"];
      else process.env["BOOKING_MCP_STEP_TIMEOUT_MS"] = prev;
    }
  });
});
