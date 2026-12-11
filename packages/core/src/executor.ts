import type { Locator, LocatorCandidate } from "./scenario-schema.js";

/**
 * Port the interpreter calls to touch a page. Implemented by the browser
 * package (Playwright); tests use in-memory fakes. Keeps packages/core free of
 * a Playwright dependency.
 */

/** A page element captured for loop iteration (opaque to core). */
export interface LoopElement {
  text(): Promise<string>;
}

export interface StepExecutor {
  navigate(url: string, timeoutMs: number): Promise<void>;
  click(locator: Locator, within: Locator | LoopElement | undefined, timeoutMs: number): Promise<void>;
  fill(locator: Locator, within: Locator | LoopElement | undefined, value: string, timeoutMs: number): Promise<void>;
  select(locator: Locator, within: Locator | LoopElement | undefined, value: string, timeoutMs: number): Promise<void>;
  check(locator: Locator, checked: boolean, timeoutMs: number): Promise<void>;
  press(locator: Locator | undefined, key: string, timeoutMs: number): Promise<void>;
  /** Wait for a selector (or plain ms when selector is undefined). */
  wait(selector: Locator | undefined, ms: number | undefined, timeoutMs: number): Promise<void>;
  assertVisible(locator: Locator, timeoutMs: number): Promise<void>;
  assertHidden(locator: Locator, timeoutMs: number): Promise<void>;
  assertText(locator: Locator, expected: string, timeoutMs: number): Promise<void>;
  assertUrl(expected: string): Promise<void>;
  text(locator: Locator, within: Locator | LoopElement | undefined, timeoutMs: number): Promise<string>;
  /** Attribute value ("value" reads a form control's current value). */
  attr(locator: Locator, within: Locator | LoopElement | undefined, name: string, timeoutMs: number): Promise<string | null>;
  /** All elements matching the locator, in document order, for forEach loops. */
  elements(locator: Locator, timeoutMs: number): Promise<LoopElement[]>;
  /** PNG screenshot of the current page, for failure diagnostics (optional). */
  screenshot?(): Promise<Uint8Array | undefined>;
}

/** Normalize a locator spec to a candidate list: string -> CSS, bare candidate -> [candidate]. */
export function toCandidates(locator: Locator): LocatorCandidate[] {
  if (typeof locator === "string") return [{ kind: "css", css: locator }];
  if (Array.isArray(locator)) return locator;
  return [locator as LocatorCandidate]; // tolerate a single bare candidate
}
