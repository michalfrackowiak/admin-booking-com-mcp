import type { Page, BrowserContext } from "playwright-core";
import { AppError } from "@abm/core";
import { recorderInitScript } from "./injected.js";

export interface RawRecorderEvent {
  kind: "click" | "fill" | "select" | "check" | "press";
  value?: string | boolean;
  candidates: unknown[];
  url: string;
  ts: number;
}

export interface DraftStep {
  type: "navigate" | "click" | "fill" | "select" | "check" | "press" | "assert";
  label?: string;
  locator?: unknown[];
  value?: string | boolean;
  key?: string;
  url?: string;
}

const BINDING = "__abmRecord";

// exposeBinding can only register a name once per context; route events to
// every recorder attached to that context (each filters on `collecting`).
const boundContexts = new WeakMap<BrowserContext, Promise<void>>();
const recordersByContext = new WeakMap<BrowserContext, Set<Recorder>>();

async function ensureBinding(context: BrowserContext, recorder: Recorder): Promise<void> {
  let set = recordersByContext.get(context);
  if (!set) {
    set = new Set<Recorder>();
    recordersByContext.set(context, set);
  }
  set.add(recorder);
  let bound = boundContexts.get(context);
  if (!bound) {
    bound = context.exposeBinding(BINDING, (_source, payload: RawRecorderEvent) => {
      for (const r of recordersByContext.get(context) ?? []) r.handleEvent(payload);
    });
    boundContexts.set(context, bound);
  }
  await bound;
}

/**
 * Records user actions on a page into draft scenario steps.
 * Start before the user interacts; `draft()` returns the cleaned-up steps.
 */
export class Recorder {
  private events: RawRecorderEvent[] = [];
  private navigations: Array<{ url: string; ts: number }> = [];
  private collecting = false;
  private context: BrowserContext | null = null;
  private page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  async start(): Promise<void> {
    if (this.collecting) throw new AppError("E_INTERNAL", "Recorder already started");
    this.context = this.page.context();
    await ensureBinding(this.context, this);
    // The init script only applies to frames created after it is added; for the
    // current document, evaluate it directly as well.
    await this.context.addInitScript(recorderInitScript);
    for (const frame of this.page.frames()) {
      await frame.evaluate(recorderInitScript).catch(() => undefined);
    }
    this.page.on("framenavigated", (frame) => {
      if (frame === this.page.mainFrame() && this.collecting) {
        this.navigations.push({ url: frame.url(), ts: Date.now() });
      }
    });
    this.collecting = true;
  }

  /** Called by the shared context binding; filters on the collecting flag. */
  handleEvent(payload: RawRecorderEvent): void {
    if (this.collecting) this.events.push(payload);
  }

  async stop(): Promise<void> {
    this.collecting = false;
    recordersByContext.get(this.context!)?.delete(this);
    // Finalize a pending input merge in every live frame by blurring the active
    // element (roadmap_v2 R10): blur fires the in-page change/blur flush, no
    // synthetic key press needed.
    for (const frame of this.page.frames()) {
      await frame
        .evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
        .catch(() => undefined);
    }
    this.context = null;
  }

  /** Merged, ordered draft steps (navigations interleaved with actions). */
  draft(): DraftStep[] {
    const timeline: Array<{ ts: number; step: DraftStep }> = [];
    for (const nav of this.navigations) {
      if (nav.url === "about:blank") continue;
      timeline.push({ ts: nav.ts, step: { type: "navigate", url: nav.url } });
    }
    for (const ev of this.events) {
      if (ev.kind === "click") {
        timeline.push({ ts: ev.ts, step: { type: "click", locator: ev.candidates } });
      } else if (ev.kind === "fill") {
        timeline.push({ ts: ev.ts, step: { type: "fill", locator: ev.candidates, value: String(ev.value ?? "") } });
      } else if (ev.kind === "select") {
        timeline.push({ ts: ev.ts, step: { type: "select", locator: ev.candidates, value: String(ev.value ?? "") } });
      } else if (ev.kind === "check") {
        timeline.push({ ts: ev.ts, step: { type: "check", locator: ev.candidates, value: Boolean(ev.value) } });
      } else if (ev.kind === "press") {
        timeline.push({ ts: ev.ts, step: { type: "press", key: String(ev.value ?? "Enter") } });
      }
    }
    timeline.sort((a, b) => a.ts - b.ts);
    const steps = timeline.map((t) => t.step);
    return dedupeNavigations(steps);
  }

  /** Draft with one fill's value replaced by a value-store reference (roadmap: "mark value as variable"). */
  markValueAsVariable(draft: DraftStep[], stepIndex: number, name: string): DraftStep[] {
    const step = draft[stepIndex];
    if (!step || step.type !== "fill") {
      throw new AppError("E_INTERNAL", `Step ${stepIndex} is not a fill step`);
    }
    const updated = [...draft];
    updated[stepIndex] = { ...step, value: `{{values.${name}}}` };
    return updated;
  }
}

/** Drop navigations that duplicate the previous step's page (SPA hash changes). */
function dedupeNavigations(steps: DraftStep[]): DraftStep[] {
  const out: DraftStep[] = [];
  let lastUrl: string | null = null;
  for (const step of steps) {
    if (step.type === "navigate") {
      if (step.url === lastUrl) continue;
      lastUrl = step.url ?? null;
      out.push(step);
    } else {
      out.push(step);
    }
  }
  // leading navigate to about:blank or about the start page is kept; that's fine
  return out;
}
