import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext } from "playwright-core";
import { Recorder } from "../src/recorder.js";
import { chromeCandidates, createPlaywrightExecutor } from "@abm/browser";
import { parseScenario, Interpreter, type RunEvent, type RunContext } from "@abm/core";

const PORT = 8201;
const BASE = `http://127.0.0.1:${PORT}`;

let server: ReturnType<typeof spawn>;
let context: BrowserContext | null = null;
let dir: string;

const chromePath = chromeCandidates().find((p) => p && existsSync(p));
const hasChrome = Boolean(chromePath);

beforeAll(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL("../../mock-extranet/serve.mjs", import.meta.url)), String(PORT)], {
    stdio: "ignore",
  });
  await new Promise((r) => setTimeout(r, 600));
  if (hasChrome) {
    dir = mkdtempSync(join(tmpdir(), "abm-recorder-"));
    context = await chromium.launchPersistentContext(dir, { executablePath: chromePath!, headless: true });
  }
});

afterAll(async () => {
  if (context) await context.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  server?.kill();
});

function makeCtx(): RunContext {
  const events: RunEvent[] = [];
  return {
    scope: { values: { price: "77" }, params: {}, vars: {}, loopVars: [] },
    controller: { checkpoint: async () => {} } as never,
    dryRun: false,
    defaultTimeoutMs: 5000,
    elementStack: [],
    datasets: new Map(),
    emit: (e) => events.push({ ...e, ts: new Date().toISOString() }),
  };
}

describe.skipIf(!hasChrome)("recorder vs mock extranet", () => {
  it("records click, fill, save actions as replayable draft steps", { timeout: 60_000 }, async () => {
    const page = await context!.newPage();
    const recorder = new Recorder(page);
    await page.goto(`${BASE}/index.html`, { waitUntil: "domcontentloaded" });
    await recorder.start();

    // user actions: open pricing, type a price, save
    await page.getByRole("link", { name: "Pricing" }).first().click();
    await page.waitForURL(/pricing\.html/);
    const priceInput = page.locator("[data-room-id=r1] .price-input");
    await priceInput.fill("88");
    await page.getByRole("button", { name: "Save prices" }).click();
    await page.waitForTimeout(900); // let the in-page merge debounce flush

    const draft = recorder.draft();
    await recorder.stop();

    const types = draft.map((s) => s.type);
    expect(types).toContain("click"); // the Pricing link
    expect(types).toContain("fill"); // the price input
    expect(types).toContain("click"); // save button

    // fill step captured the typed value
    const fill = draft.find((s) => s.type === "fill")!;
    expect(fill.value).toBe("88");

    // candidate locators are ranked: semantic first, css/xpath last
    const kinds = (fill.locator as Array<{ kind: string }>).map((c) => c.kind);
    expect(kinds.indexOf("xpath")).toBe(kinds.length - 1);
    expect(kinds).toContain("label");

    // replay the draft (minus leading navigation to index) end-to-end
    const scenario = parseScenario({
      id: "recorded",
      name: "Recorded draft",
      values: { price: "77" },
      steps: draft
        .filter((s) => !(s.type === "navigate" && !s.url.includes("pricing.html")))
        .map((s) => (s.type === "fill" ? { ...s, value: "{{values.price}}" } : s)),
    });
    const ex = createPlaywrightExecutor(page);
    await new Interpreter(ex).runScenario(scenario, makeCtx());
    expect(await priceInput.inputValue()).toBe("77");
    await page.close();
  });

  it("markValueAsVariable rewrites a fill value to a values reference", { timeout: 60_000 }, async () => {
    const page = await context!.newPage();
    const recorder = new Recorder(page);
    await page.goto(`${BASE}/pricing.html`, { waitUntil: "domcontentloaded" });
    await recorder.start();
    await page.locator("[data-room-id=r1] .price-input").fill("123");
    await page.waitForTimeout(900);
    let draft = recorder.draft();
    await recorder.stop();
    draft = recorder.markValueAsVariable(draft, draft.findIndex((s) => s.type === "fill"), "standardPrice");
    const fill = draft.find((s) => s.type === "fill")!;
    expect(fill.value).toBe("{{values.standardPrice}}");
    await page.close();
  });
});
