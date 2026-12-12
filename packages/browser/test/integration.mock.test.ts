import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright-core";
import { createPlaywrightExecutor } from "../src/execute.js";
import { chromeCandidates } from "../src/launcher.js";
import { Interpreter, parseScenario, type RunEvent, type RunContext } from "@abm/core";
import { existsSync } from "node:fs";

const PORT = 8199;
const BASE = `http://127.0.0.1:${PORT}`;

let server: ReturnType<typeof spawn>;
let browser: Browser | null = null;
let dir: string;
const events: RunEvent[] = [];

const chromePath = chromeCandidates().find((p) => p && existsSync(p));
const hasChrome = Boolean(chromePath);

beforeAll(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL("../../mock-extranet/serve.mjs", import.meta.url)), String(PORT)], {
    stdio: "ignore",
  });
  await new Promise((r) => setTimeout(r, 600));
  if (hasChrome) {
    dir = mkdtempSync(join(tmpdir(), "abm-browser-"));
    browser = await chromium.launchPersistentContext(dir, { executablePath: chromePath!, headless: true });
  }
});

afterAll(async () => {
  if (browser) await browser.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  server?.kill();
});

function makeCtx(): RunContext {
  events.length = 0;
  return {
    scope: { values: { newPrice: "95" }, params: {}, vars: {}, loopVars: [] },
    controller: { checkpoint: async () => {} } as never,
    dryRun: false,
    defaultTimeoutMs: 5000,
    elementStack: [],
    datasets: new Map(),
    emit: (e) => events.push({ ...e, ts: new Date().toISOString() }),
  };
}

const scenario = parseScenario({
  id: "mock-price-update",
  name: "Update single room price on mock extranet",
  values: { newPrice: "95" },
  steps: [
    { type: "navigate", url: `${BASE}/pricing.html` },
    { type: "assert", kind: "visible", locator: [{ kind: "testId", testId: "rooms-table" }] },
    { type: "fill", locator: [{ kind: "label", label: "Price for Single Budget" }, { kind: "css", css: "[data-room-id=r1] .price-input" }], value: "{{values.newPrice}}" },
    { type: "click", locator: [{ kind: "role", role: "button", name: "Save prices" }, { kind: "css", css: "#save-prices" }] },
    { type: "wait", selector: { kind: "testId", testId: "saved-toast" } },
    { type: "assert", kind: "text", locator: [{ kind: "testId", testId: "saved-toast" }], value: "saved successfully" },
    { type: "assert", kind: "url", value: "pricing.html" },
  ],
});

describe("integration: interpreter + playwright executor vs mock extranet", () => {
  it("runs a hand-written scenario end-to-end with a full event log", { timeout: 90_000 }, async () => {
    if (!browser) return; // no Chrome on this machine; unit tests cover the logic
    const page = await browser.newPage();
    const executor = createPlaywrightExecutor(page);
    await new Interpreter(executor).runScenario(scenario, makeCtx());

    const stepEnds = events.filter((e) => e.kind === "step_end" && e.status === "ok");
    expect(stepEnds.length).toBe(scenario.steps.length);
    expect(events.at(-1)).toMatchObject({ kind: "run_end", status: "ok" });

    // the value persisted through the mock's save + re-render
    const price = await page.locator("[data-room-id=r1] .price-input").inputValue();
    expect(price).toBe("95");
  });

  it("dry-run skips the save click and reports dry steps", { timeout: 90_000 }, async () => {
    if (!browser) return;
    const page = await browser.newPage();
    const executor = createPlaywrightExecutor(page);
    const ctx = makeCtx();
    ctx.dryRun = true;
    await new Interpreter(executor).runScenario(scenario, ctx);
    const dry = events.filter((e) => e.status === "dry");
    expect(dry.map((e) => e.stepType)).toEqual(["fill", "click"]);
  });

  it("runs the reference reservations-export scenario end-to-end", { timeout: 90_000 }, async () => {
    if (!browser) return;
    const { readFileSync, mkdtempSync } = await import("node:fs");
    const { exportRecords } = await import("@abm/exporters");
    const page = await browser.newPage();
    const executor = createPlaywrightExecutor(page);
    const ctx = makeCtx();
    ctx.scope.values = { extranetBase: BASE, exportName: "reservations", pages: [1, 2, 3, 4, 5] };
    const exported: Array<{ format: string; path: string }> = [];
    const outDir = mkdtempSync(join(tmpdir(), "abm-ref-export-"));
    ctx.exportDataset = async (name, format, records) => {
      const p = await exportRecords(records, format, join(outDir, `${name}.${format}`));
      exported.push({ format, path: p });
      return p;
    };

    // reference scenario, pointed at the mock extranet
    const raw = JSON.parse(readFileSync(fileURLToPath(new URL("../../../scenarios/reference-reservations-export.json", import.meta.url)), "utf8"));
    raw.steps[0].url = `${BASE}/index.html`; // dashboard = property list
    // page loop navigate step: steps[3] = property loop -> do[0] = page loop -> do[0] = navigate
    raw.steps[3].do[0].do[0].url = `${BASE}/reservations.html?prop={{property.propertyId}}&page={{page}}`;
    const scenario = parseScenario(raw);

    await new Interpreter(executor).runScenario(scenario, ctx);

    const data = ctx.datasets.get("reservations")!;
    // the mock serves the same reservations for both properties; dedupe by
    // confirmation collapses them — exactly the intended semantics
    expect(data).toHaveLength(3);
    expect(data[0]).toEqual({ confirmation: "ABC123", guest: "Jane Doe", status: "confirmed", total: 180, propertyId: "1001" });
    expect(exported.map((e) => e.format).sort()).toEqual(["json", "xlsx"]);
    for (const e of exported) expect(readFileSync(e.path)).toBeTruthy();
    rmSync(outDir, { recursive: true, force: true });
    await page.close();
  });

  it("falls back to later locator candidates and throws E_LOCATOR_NOT_FOUND when none match", { timeout: 90_000 }, async () => {
    if (!browser) return;
    const page = await browser.newPage();
    await page.goto(`${BASE}/index.html`, { waitUntil: "domcontentloaded" });
    const executor = createPlaywrightExecutor(page);
    await expect(executor.click([{ kind: "css", css: "#does-not-exist" }, { kind: "text", text: "no such text" }], undefined, 1500)).rejects.toMatchObject({
      code: "E_LOCATOR_NOT_FOUND",
    });
  });

  it("forEach over room rows sets prices conditionally with within:item", { timeout: 90_000 }, async () => {
    if (!browser) return;
    const page = await browser.newPage();
    const executor = createPlaywrightExecutor(page);
    const ctx = makeCtx();
    ctx.scope.values = { familyPrice: "199" };
    const loopScenario = parseScenario({
      id: "loop-prices",
      name: "Set family price",
      steps: [
        { type: "navigate", url: `${BASE}/pricing.html` },
        {
          type: "forEach",
          list: { locator: "[data-room-row]", itemAs: "room" },
          do: [
            { type: "fill", locator: ".price-input", within: "item", value: "{{values.familyPrice}}", when: "contains(room.text, 'Family Suite')" },
          ],
        },
        { type: "click", locator: [{ kind: "role", role: "button", name: "Save prices" }] },
        { type: "wait", selector: { kind: "testId", testId: "saved-toast" } },
      ],
    });
    await new Interpreter(executor).runScenario(loopScenario, ctx);
    expect(await page.locator("[data-room-id=r3] .price-input").inputValue()).toBe("199");
    expect(await page.locator("[data-room-id=r1] .price-input").inputValue()).toBe("70"); // untouched
    await page.close();
  });

  // Roadmap_v2 R1: the extranet renders content inside iframes. The fixture
  // page repeats ambiguous decoy inputs in the main frame; the real editor is
  // an iframe. Replay must resolve candidates in the frame where they are
  // unique and leave the decoys untouched.
  it("resolves candidates inside iframes and prefers the frame where they are unique", { timeout: 90_000 }, async () => {
    if (!browser) return;
    const page = await browser.newPage();
    const executor = createPlaywrightExecutor(page);
    const ctx = makeCtx();
    ctx.scope.values = { familyPrice: "188" };
    const framedScenario = parseScenario({
      id: "framed-price-update",
      name: "Update price inside an iframe",
      steps: [
        { type: "navigate", url: `${BASE}/framed-pricing.html` },
        { type: "wait", selector: { kind: "testId", testId: "rooms-table" } }, // iframe content attached
        // ambiguous in the main frame (2 decoys), unique in the iframe
        { type: "fill", locator: [{ kind: "label", label: "Price for Family Suite" }, { kind: "css", css: ".price-input" }], value: "{{values.familyPrice}}" },
        { type: "click", locator: [{ kind: "role", role: "button", name: "Save prices" }] },
        { type: "wait", selector: { kind: "testId", testId: "saved-toast" } },
        { type: "assert", kind: "text", locator: { kind: "testId", testId: "saved-toast" }, value: "saved successfully" },
      ],
    });
    await new Interpreter(executor).runScenario(framedScenario, ctx);

    // the price landed in the iframe's editor (and was persisted by its save)
    const frame = page.frames().find((f) => f.url().includes("pricing-embed.html"))!;
    expect(await frame.locator("[data-room-id=r3] .price-input").inputValue()).toBe("188");
    // main-frame decoys untouched
    const decoys = page.locator("section.summary .price-input");
    expect(await decoys.count()).toBe(2);
    expect(await decoys.nth(0).inputValue()).toBe("0");
    expect(await decoys.nth(1).inputValue()).toBe("0");
    await page.close();
  });
});
