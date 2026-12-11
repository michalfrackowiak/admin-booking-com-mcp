/**
 * Injected recorder script (roadmap §Phase 3). Runs in every frame via
 * `context.addInitScript`. Captures click/fill/select/check/press actions and
 * submits them through the `__abmRecord` binding exposed with
 * `context.exposeBinding`. Keystrokes are merged into a single fill per focus
 * session; noise (hover, scroll) is ignored. This file must stay
 * self-contained: it is serialized into the page and cannot reference imports.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export function recorderInitScript(): void {
  const w = window as any;
  if (w.__abmRecorderInstalled) return;
  w.__abmRecorderInstalled = true;

  const queue: any[] = [];
  let bound = false;

  function send(payload: any): void {
    if (typeof w.__abmRecord === "function") {
      if (!bound) {
        bound = true;
        for (const p of queue.splice(0)) w.__abmRecord(p);
      }
      w.__abmRecord(payload);
    } else {
      queue.push(payload);
    }
  }

  function isEditable(el: Element): boolean {
    const tag = el.tagName;
    return (
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      (tag === "INPUT" && !["button", "submit", "checkbox", "radio", "file", "image"].includes((el as HTMLInputElement).type))
    );
  }

  function accessibleName(el: Element): string | null {
    const aria = el.getAttribute("aria-label") ?? el.getAttribute("aria-labelledby");
    if (aria) return aria.trim() || null;
    const labeledBy = el.getAttribute("aria-labelledby");
    if (labeledBy) {
      const label = document.getElementById(labeledBy);
      if (label?.textContent?.trim()) return label.textContent.trim();
    }
    if (el.id) {
      const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (label?.textContent?.trim()) return label.textContent.trim();
    }
    const inner = (el as HTMLElement).innerText?.trim();
    if (inner && inner.length <= 80) return inner;
    const value = (el as HTMLInputElement).value?.trim();
    if (value && value.length <= 80) return value;
    return null;
  }

  function inferRole(el: Element): string | null {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === "BUTTON" || (tag === "INPUT" && ["button", "submit"].includes((el as HTMLInputElement).type))) return "button";
    if (tag === "A" && (el as HTMLAnchorElement).href) return "link";
    if (tag === "INPUT" || tag === "TEXTAREA") {
      const type = (el as HTMLInputElement).type;
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      return "textbox";
    }
    if (tag === "SELECT") return "combobox";
    if (tag === "H1" || tag === "H2" || tag === "H3") return "heading";
    return null;
  }

  function cssUnique(selector: string): number {
    try {
      return document.querySelectorAll(selector).length;
    } catch {
      return 999;
    }
  }

  function cssPath(el: Element): string {
    if (el.id) {
      const byId = `#${CSS.escape(el.id)}`;
      if (cssUnique(byId) === 1) return byId;
    }
    const dataTestId = el.getAttribute("data-testid");
    if (dataTestId) {
      const byTid = `[data-testid="${dataTestId}"]`;
      if (cssUnique(byTid) === 1) return byTid;
    }
    // climb up to 4 levels building nth-child paths
    let node: Element | null = el;
    const parts: string[] = [];
    for (let depth = 0; node && depth < 4; depth++) {
      const parent: Element | null = node.parentElement;
      if (!parent) break;
      const siblings = Array.from(parent.children).filter((c: Element) => c.tagName === node!.tagName);
      const index = siblings.indexOf(node) + 1;
      const tag = node.tagName.toLowerCase();
      parts.unshift(siblings.length > 1 ? `${tag}:nth-child(${index})` : tag);
      const candidate = parts.join(" > ");
      if (cssUnique(candidate) === 1) return candidate;
      node = parent;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  }

  function candidatesFor(el: Element): any[] {
    const out: any[] = [];
    const testId = el.getAttribute("data-testid");
    if (testId) out.push({ kind: "testId", testId });
    const role = inferRole(el);
    const name = accessibleName(el);
    if (role) {
      const cand: any = { kind: "role", role };
      if (name) cand.name = name;
      out.push(cand);
    }
    if (name && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) {
      out.push({ kind: "label", label: name }); // getByLabel also matches aria-label
    }
    if (name && name.length <= 60) out.push({ kind: "text", text: name });
    if (el.id) out.push({ kind: "css", css: `#${CSS.escape(el.id)}` });
    if (testId) out.push({ kind: "css", css: `[data-testid="${testId}"]` });
    out.push({ kind: "css", css: cssPath(el) });
    out.push({ kind: "xpath", xpath: "/html/body/" + xpathSegment(el) });
    return out;
  }

  function xpathSegment(el: Element): string {
    const segments: string[] = [];
    let node: Element | null = el;
    while (node && node !== document.body) {
      const parent: Element | null = node.parentElement;
      if (!parent) break;
      const sameTag = Array.from(parent.children).filter((c: Element) => c.tagName === node!.tagName);
      const i = sameTag.indexOf(node) + 1;
      segments.unshift(node.tagName.toLowerCase() + (sameTag.length > 1 ? `[${i}]` : ""));
      node = parent;
    }
    return segments.join("/") || node?.tagName.toLowerCase() || "body";
  }

  let inputTimer: any = null;
  let lastInput: { el: Element; value: string } | null = null;
  let lastInputStart = 0;

  function flushInput(): void {
    inputTimer = null;
    if (!lastInput) return;
    const { el, value } = lastInput;
    lastInput = null;
    // ts of the FIRST keystroke, so merged fills keep their true order
    send({ kind: "fill", value, candidates: candidatesFor(el), url: location.href, ts: lastInputStart });
  }

  document.addEventListener(
    "click",
    (ev) => {
      const el = (ev.target as Element)?.closest("button, a, [role=button], label, input, select, textarea, td, th, li, [data-testid]");
      if (!el) return;
      if (isEditable(el) || el.tagName === "OPTION" || el.tagName === "LABEL") return; // handled by input/change
      send({ kind: "click", candidates: candidatesFor(el), url: location.href, ts: Date.now() });
    },
    true,
  );

  document.addEventListener(
    "input",
    (ev) => {
      const el = ev.target as Element;
      if (!isEditable(el) || el.tagName === "SELECT") return;
      if (!lastInput) lastInputStart = Date.now();
      lastInput = { el, value: (el as HTMLInputElement).value };
      if (inputTimer) clearTimeout(inputTimer);
      inputTimer = setTimeout(flushInput, 600);
    },
    true,
  );

  document.addEventListener(
    "change",
    (ev) => {
      const el = ev.target as Element;
      if (el.tagName === "SELECT") {
        send({ kind: "select", value: (el as HTMLSelectElement).value, candidates: candidatesFor(el), url: location.href, ts: Date.now() });
      } else if ((el as HTMLInputElement).type === "checkbox" || (el as HTMLInputElement).type === "radio") {
        send({
          kind: "check",
          value: (el as HTMLInputElement).checked,
          candidates: candidatesFor(el),
          url: location.href,
          ts: Date.now(),
        });
      } else if (isEditable(el)) {
        flushInput(); // finalize merged typing
      }
    },
    true,
  );

  document.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key !== "Enter") return;
      const el = ev.target as Element;
      if (!isEditable(el)) return;
      if (inputTimer) clearTimeout(inputTimer);
      flushInput();
      send({ kind: "press", value: "Enter", candidates: candidatesFor(el), url: location.href, ts: Date.now() });
    },
    true,
  );
}
