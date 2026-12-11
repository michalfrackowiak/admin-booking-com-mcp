import { chromium, type Browser, type Page } from "playwright-core";
import { AppError, type Config, type Logger } from "@abm/core";
import type { BrowserProvider, SessionProbe } from "./provider.js";
import { classifySession, type SessionSignals } from "./health.js";
import { launchChromeDetached, waitForCdpEndpoint } from "./launcher.js";

const LOGIN_SELECTORS = [
  "input[type=password]",
  "form[action*='login']",
  "input[name='loginname']",
  "input[name='password']",
];

/**
 * Default BrowserProvider: attach over CDP to a Chrome running with the
 * dedicated automation profile (ADR-001). Launches Chrome itself when no
 * instance is listening on the debug port.
 */
export class CdpBrowserProvider implements BrowserProvider {
  private browser: Browser | null = null;
  private readonly config: Config;
  private readonly log: Logger;

  constructor(config: Config, log: Logger) {
    this.config = config;
    this.log = log.child({ module: "browser.cdp" });
  }

  isAttached(): boolean {
    return this.browser !== null && this.browser.isConnected();
  }

  async attach(): Promise<Browser> {
    if (this.isAttached()) return this.browser!;
    const endpoint = `http://127.0.0.1:${this.config.chromeDebugPort}`;
    try {
      this.browser = await chromium.connectOverCDP(endpoint, { timeout: 5_000 });
      this.log.info({ endpoint }, "attached to running Chrome");
      return this.browser;
    } catch {
      this.log.info({ endpoint }, "no Chrome on debug port, launching one");
    }
    launchChromeDetached(this.config);
    await waitForCdpEndpoint(this.config.chromeDebugPort);
    try {
      this.browser = await chromium.connectOverCDP(endpoint, { timeout: 10_000 });
    } catch (e) {
      throw new AppError("E_BROWSER_ATTACH_FAILED", `Could not attach over CDP to ${endpoint}`, {
        cause: String(e),
      });
    }
    this.log.info({ endpoint, profile: this.config.chromeProfileDir }, "launched Chrome and attached");
    return this.browser;
  }

  async detach(): Promise<void> {
    if (this.browser) {
      await this.browser.close().catch(() => undefined); // close() detaches only
      this.browser = null;
      this.log.info("detached from Chrome");
    }
  }

  async getPage(): Promise<Page> {
    const browser = await this.attach();
    const context = browser.contexts()[0] ?? (await browser.newContext());
    return context.pages()[0] ?? (await context.newPage());
  }

  async getProbe(): Promise<SessionProbe> {
    const page = await this.getPage();
    return pageToProbe(page);
  }

  /** Run the session health check against the active page. */
  async sessionState(): Promise<{
    state: ReturnType<typeof classifySession>;
    url: string;
    title: string;
  }> {
    const probe = await this.getProbe();
    const url = await probe.url();
    const title = await probe.title();
    const hasLoginForm = await probe.hasSelector(LOGIN_SELECTORS[0]!, 250);
    const bodyText = await probe.bodyText(2_000);
    const state = classifySession({ url, title, bodyText, hasLoginForm } satisfies SessionSignals);
    this.log.debug({ state, url }, "session health check");
    return { state, url, title };
  }
}

/** Wrap a Playwright page into the mockable SessionProbe surface. */
export function pageToProbe(page: Page): SessionProbe {
  return {
    url: async () => page.url(),
    title: () => page.title(),
    hasSelector: (selector, timeoutMs = 250) =>
      page
        .locator(selector)
        .first()
        .waitFor({ state: "attached", timeout: timeoutMs })
        .then(() => true)
        .catch(() => false),
    bodyText: (limit) =>
      page
        .locator("body")
        .innerText({ timeout: 2_000 })
        .then((t) => t.slice(0, limit))
        .catch(() => ""),
  };
}
