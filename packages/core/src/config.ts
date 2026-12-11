import { z } from "zod";
import { homedir } from "node:os";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AppError } from "./errors.js";

export const configSchema = z.object({
  /** Chrome executable path; auto-detected when empty. */
  chromePath: z.string().optional(),
  /** Dedicated Chrome profile directory (never the user's default profile). */
  chromeProfileDir: z.string().default(join(homedir(), ".admin-booking-com-mcp", "chrome-profile")),
  /** CDP remote debugging port. */
  chromeDebugPort: z.number().int().min(1024).max(65535).default(9222),
  /** Extranet base URL (kept configurable for tests / mock extranet). */
  extranetBaseUrl: z.string().default("https://admin.booking.com"),
  /** Log level for pino. */
  logLevel: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
  /** Where exports (XLSX/CSV/JSON) are written. */
  exportDir: z.string().default(join(homedir(), ".admin-booking-com-mcp", "exports")),
  /** Purge runs+events older than this many days on server start (0 = keep all). (roadmap_v2 R5) */
  retentionDays: z.number().int().min(0).max(3650).default(30),
  /** Prune failure screenshots beyond this count on server start (0 = keep all). */
  maxScreenshots: z.number().int().min(0).max(10_000).default(200),
  /** SQLite database file. */
  dbPath: z.string().default(join(homedir(), ".admin-booking-com-mcp", "data.db")),
  /** Global per-step timeout in ms. */
  stepTimeoutMs: z.number().int().min(1000).default(30_000),
  /** Base delay between steps, randomized +-50% (human-like pacing). */
  stepDelayMs: z.number().int().min(0).default(400),
});

export type Config = z.infer<typeof configSchema>;
export type ConfigInput = z.input<typeof configSchema>;

const CONFIG_FILE = join(homedir(), ".admin-booking-com-mcp", "config.json");
const ENV_PREFIX = "BOOKING_MCP_";

/**
 * Load configuration from (lowest to highest priority):
 * defaults -> config file (~/.admin-booking-com-mcp/config.json) -> env
 * (BOOKING_MCP_*).
 */
export function loadConfig(overrides: ConfigInput = {}): Config {
  let fileConfig: Record<string, unknown> = {};
  if (existsSync(CONFIG_FILE)) {
    try {
      fileConfig = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Record<string, unknown>;
    } catch (e) {
      throw new AppError("E_CONFIG", `Config file ${CONFIG_FILE} is not valid JSON`, {
        cause: String(e),
      });
    }
  }

  const envConfig: Record<string, unknown> = {};
  // Env name = BOOKING_MCP_ + schema key in SCREAMING_SNAKE_CASE, e.g.
  // stepTimeoutMs -> BOOKING_MCP_STEP_TIMEOUT_MS.
  for (const key of Object.keys(configSchema.shape)) {
    const envName = ENV_PREFIX + key.replace(/[A-Z]/g, (c) => "_" + c).toUpperCase();
    const value = process.env[envName];
    if (value === undefined) continue;
    envConfig[key] = /^\d+$/.test(value) ? Number(value) : value;
  }

  const parsed = configSchema.safeParse({ ...fileConfig, ...envConfig, ...overrides });
  if (!parsed.success) {
    throw new AppError("E_CONFIG", "Invalid configuration", {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  parsed.data.exportDir = resolve(parsed.data.exportDir);
  if (!existsSync(parsed.data.exportDir)) mkdirSync(parsed.data.exportDir, { recursive: true });
  parsed.data.dbPath = resolve(parsed.data.dbPath);
  return parsed.data;
}

