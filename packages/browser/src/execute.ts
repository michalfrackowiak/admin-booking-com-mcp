import type { Locator, Page } from "playwright-core";
import { AppError } from "@abm/core";
import { toCandidates, type StepExecutor, type LoopElement } from "@abm/core";
import type { LocatorCandidate } from "@abm/core";

export interface ResolvedLocator {
  locator: Locator;
  /** The candidate's full locator (not reduced to .first()) — for list operations. */
  base: Locator;
  candidate: LocatorCandidate;
}

/**
 * Resolve a candidate relative to a root (page or container locator).
 * Each candidate kind maps to the highest-level Playwright API so role/label/
 * text candidates are semantic, not structural.
 */
function resolveCandidate(root: Page | Locator, candidate: LocatorCandidate): Locator {
  switch (candidate.kind) {
    case "role":
      return root.getByRole(candidate.role as never, candidate.name !== undefined ? { name: candidate.name } : {});
    case "label":
      return root.getByLabel(candidate.label);
    case "text":
      return root.getByText(candidate.text);
    case "testId":
      return root.getByTestId(candidate.testId);
    case "css":
      return root.locator(candidate.css);
    case "xpath":
      return root.locator(`xpath=${candidate.xpath}`);
  }
}

/**
 * Try candidates in order; the first one that attaches within its slice of the
 * timeout wins. Throws E_LOCATOR_NOT_FOUND listing all tried candidates.
 */
export async function resolveWithFallback(
  root: Page | Locator,
  candidates: LocatorCandidate[],
  timeoutMs: number,
): Promise<ResolvedLocator> {
  const slice = Math.max(200, Math.floor(timeoutMs / Math.max(1, candidates.length)));
  const tried: string[] = [];
  for (const candidate of candidates) {
    const locator = resolveCandidate(root, candidate);
    try {
      await locator.first().waitFor({ state: "attached", timeout: slice });
      return { locator: locator.first(), base: locator, candidate };
    } catch {
      tried.push(describeCandidate(candidate));
    }
  }
  throw new AppError("E_LOCATOR_NOT_FOUND", "No locator candidate matched", { tried });
}

export function describeCandidate(candidate: LocatorCandidate): string {
  switch (candidate.kind) {
    case "role":
      return `role=${candidate.role}[name=${candidate.name ?? ""}]`;
    case "label":
      return `label=${candidate.label}`;
    case "text":
      return `text=${candidate.text}`;
    case "testId":
      return `testId=${candidate.testId}`;
    case "css":
      return `css=${candidate.css}`;
    case "xpath":
      return `xpath=${candidate.xpath}`;
  }
}

/** Loop element backed by a Playwright locator (one forEach iteration). */
export class PlaywrightLoopElement implements LoopElement {
  constructor(readonly pwLocator: Locator) {}
  async text(): Promise<string> {
    return (await this.pwLocator.textContent({ timeout: 2000 })) ?? "";
  }
}

/** Build a StepExecutor around a Playwright page. */
export function createPlaywrightExecutor(page: Page): StepExecutor {
  async function resolve(
    locatorSpec: Parameters<StepExecutor["click"]>[0],
    within: Parameters<StepExecutor["click"]>[1],
    timeoutMs: number,
  ): Promise<ResolvedLocator> {
    type Spec = Parameters<StepExecutor["click"]>[0];
    let root: Page | Locator;
    if (within === undefined) {
      root = page;
    } else if (within instanceof PlaywrightLoopElement) {
      root = within.pwLocator;
    } else {
      root = (await resolveWithFallback(page, toCandidates(within as Spec), timeoutMs)).locator;
    }
    return resolveWithFallback(root, toCandidates(locatorSpec), timeoutMs);
  }

  return {
    async navigate(url, timeoutMs) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    },
    async click(locatorSpec, within, timeoutMs) {
      const { locator } = await resolve(locatorSpec, within, timeoutMs);
      await locator.click({ timeout: timeoutMs });
    },
    async fill(locatorSpec, within, value, timeoutMs) {
      const { locator } = await resolve(locatorSpec, within, timeoutMs);
      await locator.fill(value, { timeout: timeoutMs });
    },
    async select(locatorSpec, within, value, timeoutMs) {
      const { locator } = await resolve(locatorSpec, within, timeoutMs);
      await locator.selectOption(value, { timeout: timeoutMs });
    },
    async check(locatorSpec, checked, timeoutMs) {
      const { locator } = await resolve(locatorSpec, undefined, timeoutMs);
      if (checked) await locator.check({ timeout: timeoutMs });
      else await locator.uncheck({ timeout: timeoutMs });
    },
    async press(locatorSpec, key, timeoutMs) {
      if (locatorSpec) {
        const { locator } = await resolve(locatorSpec, undefined, timeoutMs);
        await locator.press(key, { timeout: timeoutMs });
      } else {
        await page.keyboard.press(key);
      }
    },
    async wait(selector, ms, timeoutMs) {
      if (selector) {
        await resolveWithFallback(page, toCandidates(selector), timeoutMs);
      } else {
        await page.waitForTimeout(ms ?? 0);
      }
    },
    async assertVisible(locatorSpec, timeoutMs) {
      const { locator, candidate } = await resolveWithFallback(page, toCandidates(locatorSpec), timeoutMs);
      const visible = await locator.isVisible();
      if (!visible) {
        throw new AppError("E_ASSERTION_FAILED", "Element is not visible", { matched: describeCandidate(candidate) });
      }
    },
    async assertHidden(locatorSpec, timeoutMs) {
      try {
        await resolveWithFallback(page, toCandidates(locatorSpec), timeoutMs);
      } catch {
        return; // not found at all counts as hidden
      }
      const { locator } = await resolveWithFallback(page, toCandidates(locatorSpec), timeoutMs);
      if (await locator.isVisible()) {
        throw new AppError("E_ASSERTION_FAILED", "Element is visible but expected hidden");
      }
    },
    async assertText(locatorSpec, expected, timeoutMs) {
      const { locator, candidate } = await resolveWithFallback(page, toCandidates(locatorSpec), timeoutMs);
      const actual = await locator.textContent({ timeout: timeoutMs });
      if (actual === null || !actual.includes(expected)) {
        throw new AppError("E_ASSERTION_FAILED", `Text assertion failed`, {
          expected,
          actual: actual ?? null,
          matched: describeCandidate(candidate),
        });
      }
    },
    async assertUrl(expected) {
      if (!page.url().includes(expected)) {
        throw new AppError("E_ASSERTION_FAILED", "URL assertion failed", { expected, actual: page.url() });
      }
    },
    async text(locatorSpec, within, timeoutMs) {
      const { locator } = await resolve(locatorSpec, within, timeoutMs);
      return locator.textContent({ timeout: timeoutMs }).then((t) => t ?? "");
    },
    async attr(locatorSpec, within, name, timeoutMs) {
      const { locator } = await resolve(locatorSpec, within, timeoutMs);
      if (name === "value") return locator.inputValue({ timeout: timeoutMs });
      return locator.getAttribute(name, { timeout: timeoutMs });
    },
    async elements(locatorSpec, timeoutMs) {
      const { base } = await resolveWithFallback(page, toCandidates(locatorSpec), timeoutMs);
      const count = await base.count();
      return Array.from({ length: count }, (_v, i) => new PlaywrightLoopElement(base.nth(i)));
    },
    async screenshot() {
      try {
        return await page.screenshot({ type: "png", timeout: 5000 });
      } catch {
        return undefined;
      }
    },
  };
}
