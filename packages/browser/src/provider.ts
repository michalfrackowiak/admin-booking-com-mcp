/**
 * Browser layer contract (ADR-001). The default provider attaches over CDP to a
 * Chrome the user started and logged into manually. Alternative providers
 * (extension relay, persistent launch) implement the same interface.
 */
import type { Browser, Page } from "playwright-core";

/** User-facing session health state. */
export type SessionState =
  | "not_attached"
  | "logged_out"
  | "challenge"
  | "authenticated"
  | "unknown";

/** Minimal page surface the health check needs (mockable in tests). */
export interface SessionProbe {
  url(): Promise<string>;
  title(): Promise<string>;
  hasSelector(selector: string, timeoutMs?: number): Promise<boolean>;
  bodyText(limit: number): Promise<string>;
}

export interface BrowserProvider {
  /** Attach to (or launch) the browser. Idempotent. */
  attach(): Promise<Browser>;
  /** Detach without closing the user's browser. */
  detach(): Promise<void>;
  /** True while attached. */
  isAttached(): boolean;
  /** The active page of the first context, creating it if needed. */
  getPage(): Promise<Page>;
  /** A probe around the active page for the session health check. */
  getProbe(): Promise<SessionProbe>;
}
