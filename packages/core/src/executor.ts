import type { Locator, LocatorCandidate } from "./scenario-schema.js";

/**
 * Port the interpreter calls to touch a page. Implemented by the browser
 * package (Playwright); tests use in-memory fakes. Keeps packages/core free of
 * a Playwright dependency.
 */

export interface LocatedElement {
  text(): Promise<string>;
  attribute(name: string): Promise<string | null>;
}

export interface StepExecutor {
  navigate(url: string, timeoutMs: number): Promise<void>;
  click(locator: Locator, within: Locator | undefined, timeoutMs: number): Promise<void>;
  fill(locator: Locator, within: Locator | undefined, value: string, timeoutMs: number): Promise<void>;
  select(locator: Locator, within: Locator | undefined, value: string, timeoutMs: number): Promise<void>;
  check(locator: Locator, checked: boolean, timeoutMs: number): Promise<void>;
  press(locator: Locator | undefined, key: string, timeoutMs: number): Promise<void>;
  /** Wait for a selector (or plain ms when selector is undefined). */
  wait(selector: Locator | undefined, ms: number | undefined, timeoutMs: number): Promise<void>;
  assertVisible(locator: Locator, timeoutMs: number): Promise<void>;
  assertHidden(locator: Locator, timeoutMs: number): Promise<void>;
  assertText(locator: Locator, expected: string, timeoutMs: number): Promise<void>;
  assertUrl(expected: string): Promise<void>;
  text(locator: Locator, timeoutMs: number): Promise<string>;
}

/** Normalize a locator to a candidate list: string -> CSS, single candidate -> [candidate]. */
export function toCandidates(locator: Locator): LocatorCandidate[] {
  if (typeof locator === "string") return [{ kind: "css", css: locator }];
  if (Array.isArray(locator)) return locator;
  return [locator as LocatorCandidate]; // tolerate a single bare candidate
}
