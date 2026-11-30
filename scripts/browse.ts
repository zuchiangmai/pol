import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Role } from "@pol/zu";
import type { Context } from "cordis";
import { Window } from "happy-dom";
import { createServer, type ViteDevServer } from "vite";
import type { AppModule } from "../packages/app-kit/src/testing.ts";
import type { FeatureMap } from "./check-features.ts";

/** Minimal structural DOM container accepted by `snapshotDom` across browser and `happy-dom` nodes. */
export interface DomRootLike {
  readonly children: Iterable<unknown>;
}

/** Interactive DOM element reference (`@e1`, `@e2`, ...) for low-token agent navigation. */
export interface InteractiveRef {
  readonly ref: string;
  readonly tag: string;
  readonly role: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly href: string | undefined;
  readonly value: string | undefined;
  readonly element: HTMLElement;
}

/** Compact, token-efficient snapshot of a rendered DOM surface. */
export interface DomSnapshot {
  readonly title: string;
  readonly headings: readonly string[];
  readonly textPreview: string;
  readonly elements: readonly InteractiveRef[];
}

/** Step command executed against an `InteractiveRef` in a `DomSnapshot`. */
export type BrowseStep =
  | { readonly kind: "click"; readonly ref: string }
  | { readonly kind: "fill"; readonly ref: string; readonly value: string };

const IGNORED_TAGS = new Set(["SCRIPT", "STYLE", "SVG", "NOSCRIPT", "TEMPLATE"]);

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function isHidden(el: Element): boolean {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
  if ((el as HTMLInputElement).type === "hidden") return true;
  return false;
}

function visibleText(node: Node, chunks: string[] = []): string {
  if (node.nodeType === 3) {
    const t = cleanText(node.textContent ?? "");
    if (t) chunks.push(t);
    return chunks.join(" ");
  }
  if (node.nodeType !== 1) return chunks.join(" ");
  const el = node as Element;
  if (IGNORED_TAGS.has(el.tagName) || isHidden(el)) return chunks.join(" ");
  for (const child of Array.from(el.childNodes)) visibleText(child, chunks);
  return chunks.join(" ");
}

function isInteractive(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || tag === "summary") return true;
  if (tag === "a" && el.hasAttribute("href")) return true;
  const role = el.getAttribute("role");
  if (role === "button" || role === "link" || role === "tab" || role === "checkbox" || role === "switch" || role === "menuitem") {
    return true;
  }
  return el.hasAttribute("data-yes") || el.hasAttribute("data-no");
}

function labelOfElement(el: HTMLElement): string {
  const aria = cleanText(el.getAttribute("aria-label") ?? "");
  if (aria) return aria;
  const placeholder = cleanText(el.getAttribute("placeholder") ?? "");
  if (placeholder) return placeholder;
  const title = cleanText(el.getAttribute("title") ?? "");
  if (title) return title;
  const text = cleanText(visibleText(el));
  if (text) return text.length <= 64 ? text : `${text.slice(0, 61)}...`;
  const id = el.getAttribute("id");
  if (id && el.ownerDocument) {
    const lbl = el.ownerDocument.querySelector(`label[for="${id}"]`);
    if (lbl) return cleanText(visibleText(lbl));
  }
  return el.getAttribute("name") ?? el.className.toString().split(/\s+/)[0] ?? el.tagName.toLowerCase();
}

/** Extract a compact `@e1..@eN` snapshot from a DOM container without dumping raw HTML. */
export function snapshotDom(container: DomRootLike, title = ""): DomSnapshot {
  const headings: string[] = [];
  const elements: InteractiveRef[] = [];
  let seq = 0;

  const walk = (el: Element): void => {
    if (IGNORED_TAGS.has(el.tagName) || isHidden(el)) return;
    if (/^H[1-4]$/.test(el.tagName)) {
      const h = cleanText(visibleText(el));
      if (h) headings.push(h);
    }
    const htmlEl = el as HTMLElement;
    if (isInteractive(htmlEl)) {
      seq += 1;
      const tag = htmlEl.tagName.toLowerCase();
      const role = htmlEl.getAttribute("role") ?? tag;
      const disabled = htmlEl.hasAttribute("disabled") || htmlEl.getAttribute("aria-disabled") === "true";
      const href = tag === "a" ? (htmlEl.getAttribute("href") ?? undefined) : undefined;
      const value =
        tag === "input" || tag === "textarea" || tag === "select" ? ((htmlEl as HTMLInputElement).value ?? undefined) : undefined;
      elements.push({
        ref: `@e${seq}`,
        tag,
        role,
        label: labelOfElement(htmlEl),
        disabled,
        href,
        value,
        element: htmlEl,
      });
    }
    for (const child of Array.from(el.children)) walk(child);
  };

  for (const child of Array.from(container.children)) walk(child as Element);
  const fullText = cleanText(visibleText(container as object as Node));
  const textPreview = fullText.length <= 280 ? fullText : `${fullText.slice(0, 277)}...`;
  return { title, headings, textPreview, elements };
}

/** Format a `DomSnapshot` as a compact plain-text view for agent verification logs. */
export function formatSnapshot(snap: DomSnapshot, meta: Readonly<Record<string, string | number | boolean>> = {}): string {
  const lines: string[] = [];
  const metaPairs = Object.entries(meta).map(([k, v]) => `${k}=${String(v)}`);
  if (snap.title || metaPairs.length > 0) {
    lines.push(`[page] ${snap.title ? `"${snap.title}" ` : ""}${metaPairs.join(" ")}`.trim());
  }
  if (snap.headings.length > 0) {
    lines.push(`[headings] ${snap.headings.join(" | ")}`);
  }
  lines.push(`[text] ${snap.textPreview || "(empty)"}`);
  lines.push(`[controls] (${snap.elements.length})`);
  for (const el of snap.elements) {
    const extras = [
      el.disabled ? "disabled" : "",
      el.href ? `href=${el.href}` : "",
      el.value !== undefined && el.value !== "" ? `value="${el.value}"` : "",
    ]
      .filter(Boolean)
      .join(" ");
    lines.push(`  ${el.ref} <${el.tag}> "${el.label}"${extras ? ` [${extras}]` : ""}`);
  }
  return lines.join("\n");
}

/** Execute a `click` or `fill` interaction step against a `@eN` reference in `snap`. */
export function actOnRef(snap: DomSnapshot, step: BrowseStep): void {
  const target = snap.elements.find((e) => e.ref === step.ref);
  if (!target) {
    throw new Error(`Ref ${step.ref} not found in snapshot (available: ${snap.elements.map((e) => e.ref).join(", ") || "none"})`);
  }
  if (target.disabled) {
    throw new Error(`Ref ${step.ref} ("${target.label}") is disabled`);
  }
  const doc = target.element.ownerDocument;
  const WinEvent = doc?.defaultView?.Event ?? Event;
  if (step.kind === "click") {
    target.element.click();
    return;
  }
  const input = target.element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const proto = Object.getPrototypeOf(input) as object;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor?.set) descriptor.set.call(input, step.value);
  else input.value = step.value;
  input.dispatchEvent(new WinEvent("input", { bubbles: true }));
  input.dispatchEvent(new WinEvent("change", { bubbles: true }));
}

function installHappyDomGlobals(): () => void {
  const win = new Window({ url: "http://localhost/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "HTMLElement",
    "HTMLFormElement",
    "HTMLLabelElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLAnchorElement",
    "Element",
    "Node",
    "NodeFilter",
    "DocumentFragment",
    "Text",
    "Comment",
    "Event",
    "CustomEvent",
    "MouseEvent",
    "KeyboardEvent",
    "PopStateEvent",
    "MutationObserver",
    "ResizeObserver",
    "IntersectionObserver",
    "DOMParser",
    "localStorage",
    "sessionStorage",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
    "scrollTo",
    "getComputedStyle",
    "matchMedia",
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const winBag = win as object as Record<string, unknown>;
  for (const k of keys) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    const raw = k === "window" ? win : winBag[k];
    const val = typeof raw === "function" && k !== "window" && !/^[A-Z]/.test(k) ? raw.bind(win) : raw;
    if (val !== undefined) {
      Object.defineProperty(globalThis, k, { value: val, configurable: true, writable: true });
    }
  }
  return () => {
    win.close();
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  };
}

async function settleRender(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

/** Options for mounting and inspecting a workshop app in headless `happy-dom`. */
export interface InspectAppOptions {
  readonly rootDir: string;
  readonly appId: string;
  readonly role?: "coordinator" | "resident" | "visitor";
  readonly offline?: boolean;
  readonly lang?: "zh" | "en";
  readonly steps?: readonly BrowseStep[];
}

/** Result of inspecting a workshop app's rendered UI and disposal hygiene. */
export interface InspectAppResult {
  readonly snapshot: DomSnapshot;
  readonly activeUnitsBeforeDispose: number;
  readonly leakedUnitsAfterDispose: number;
  readonly leakedSlotsAfterDispose: number;
}

/** Mount a shipped workshop app and its React client in `happy-dom`, run optional ref steps, and return its snapshot. */
export async function inspectWorkshopApp(options: InspectAppOptions): Promise<InspectAppResult> {
  const { rootDir, appId, role = "coordinator", offline = false, lang = "zh", steps = [] } = options;
  const appEntry = join(rootDir, `market/${appId}/src/index.ts`);
  const clientEntry = join(rootDir, `market/${appId}/src/client/index.ts`);
  if (!statSync(appEntry, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Unknown workshop app "${appId}" (expected market/${appId}/src/index.ts)`);
  }

  let viteServer: ViteDevServer | undefined;
  const inVitest = Boolean(process.env.VITEST);
  if (!inVitest) {
    viteServer = await createServer({
      root: rootDir,
      server: { middlewareMode: true, ws: false },
      appType: "custom",
      logLevel: "silent",
    });
  }
  const loadModule = async <T = Record<string, unknown>>(spec: string, isFile = false): Promise<T> => {
    if (viteServer) return (await viteServer.ssrLoadModule(spec)) as T;
    if (inVitest) return (await import(spec)) as T;
    return (await import(isFile ? pathToFileURL(spec).href : spec)) as T;
  };

  const restoreDom = installHappyDomGlobals();
  try {
    globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify([lang]));

    type PluginTarget = Parameters<Context["plugin"]>[0];
    const [appKitMod, testingMod, bootSandboxMod, localeMod, localeWordsMod, viewsMod, cordisMod, appMod] = await Promise.all([
      loadModule("@pol/app-kit"),
      loadModule(join(rootDir, "packages/app-kit/src/testing.ts"), true),
      loadModule("@pol/boot/sandbox"),
      loadModule<PluginTarget>("@pol/locale"),
      loadModule("@pol/locale/words"),
      loadModule("@pol/views"),
      loadModule("cordis"),
      loadModule<AppModule>(appEntry, true),
    ]);

    const applyLanguages = localeWordsMod.applyLanguages as (langs: string[]) => Promise<void>;
    const start = testingMod.start as typeof import("../packages/app-kit/src/testing.ts").start;
    const isModel = appKitMod.isModel as typeof import("@pol/app-kit").isModel;
    const guarded = bootSandboxMod.guarded as typeof import("@pol/boot/sandbox").guarded;
    const ViewService = viewsMod.ViewService as PluginTarget;
    const CordisContext = cordisMod.Context as typeof Context;

    await applyLanguages([lang]);

    const isVisitor = role === "visitor";
    const roles: readonly Role[] = role === "coordinator" ? ["coordinator"] : [];
    const me = isVisitor ? "" : "did:zu:inspector";
    const city = "did:zu:city";
    const device = start(appMod, {
      me,
      city,
      roles,
      resident: !isVisitor,
      offline,
      hangHost: offline,
    });
    if (!isVisitor) {
      device.seed(city, {
        type: "city/role",
        key: "inspect-res",
        to: city,
        body: { who: me, kind: "resident", ok: true },
      });
      if (role === "coordinator") {
        device.seed(city, {
          type: "city/role",
          key: "inspect-coord",
          to: city,
          body: { who: me, kind: "coordinator", ok: true },
        });
      }
    }
    await device.settle();

    if (!statSync(clientEntry, { throwIfNoEntry: false })?.isFile()) {
      const text = await device.text();
      const activeBefore = device.activeUnits();
      device.dispose();
      return {
        snapshot: { title: appId, headings: [], textPreview: text, elements: [] },
        activeUnitsBeforeDispose: activeBefore,
        leakedUnitsAfterDispose: device.activeUnits(),
        leakedSlotsAfterDispose: 0,
      };
    }

    const handed = device.allShown().find((s) => s.view === appId);
    if (!handed || !isModel(handed.api)) {
      throw new Error(`App "${appId}" did not expose a projection model via ctx.views.show`);
    }

    const [pageTestingMod, uiMod, rendererMod, clientMod] = await Promise.all([
      loadModule("@pol/page-testing"),
      loadModule("@pol/ui"),
      loadModule<PluginTarget>("@pol/ui/renderer"),
      loadModule<PluginTarget>(clientEntry, true),
    ]);
    const framed = pageTestingMod.framed as typeof import("@pol/page-testing").framed;
    const UiService = uiMod.UiService as PluginTarget;

    const ctx = new CordisContext();
    await ctx.plugin(ViewService);
    await ctx.plugin(rendererMod);
    await ctx.plugin(localeMod);
    const frame = await framed(ctx);
    await ctx.plugin(UiService);
    const modelFiber = ctx.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show(appId, handed.api) }, appId));
    await modelFiber;
    await settleRender(2);
    const clientFiber = await ctx.plugin(clientMod);
    frame.open(appId);
    await settleRender(10);
    let snap = snapshotDom(frame.box, document.title || appId);
    for (let wait = 0; wait < 600; wait++) {
      if (snap.elements.length > 0) break;
      await settleRender(2);
      snap = snapshotDom(frame.box, document.title || appId);
    }
    for (const step of steps) {
      actOnRef(snap, step);
      await device.settle();
      await settleRender(8);
      snap = snapshotDom(frame.box, document.title || appId);
    }

    const activeBefore = device.activeUnits();
    const rawInject = (clientMod as { inject?: unknown }).inject;
    const injectsModel = Array.isArray(rawInject) && rawInject.includes(`model.${appId}`);
    await modelFiber.dispose();
    if (!injectsModel) await clientFiber.dispose();
    await settleRender(4);
    const leakedSlots = ctx.slots.entriesOfSlot("main").filter((e) => e.options.key === appId).length;
    await ctx.fiber.dispose();
    device.dispose();
    await settleRender(4);
    const leakedUnits = device.activeUnits();

    return {
      snapshot: snap,
      activeUnitsBeforeDispose: activeBefore,
      leakedUnitsAfterDispose: leakedUnits,
      leakedSlotsAfterDispose: leakedSlots,
    };
  } finally {
    restoreDom();
    if (viteServer) await viteServer.close();
  }
}

function parseStepArgs(argv: readonly string[]): BrowseStep[] {
  const steps: BrowseStep[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--click" && argv[i + 1]) {
      steps.push({ kind: "click", ref: argv[i + 1] ?? "" });
      i += 1;
    } else if (arg === "--fill" && argv[i + 1]) {
      const raw = argv[i + 1] ?? "";
      const eq = raw.indexOf("=");
      if (eq < 0) throw new Error(`--fill expects @eN=value, got "${raw}"`);
      steps.push({ kind: "fill", ref: raw.slice(0, eq), value: raw.slice(eq + 1) });
      i += 1;
    }
  }
  return steps;
}

function printFeatureMapSummary(rootDir: string): void {
  const mapPath = join(rootDir, "docs/feature-map.json");
  const map = JSON.parse(readFileSync(mapPath, "utf8")) as FeatureMap;
  console.log(`Shell surfaces (${map.shell.length}):`);
  for (const s of map.shell) {
    console.log(`  ${s.package.padEnd(22)} routes=[${s.routes.join(", ")}] slots=[${s.slots.join(", ")}]`);
  }
  console.log(`\nWorkshop apps (${map.apps.length}):`);
  for (const a of map.apps) {
    console.log(`  ${a.route.padEnd(14)} ${a.title.padEnd(10)} (${a.category}) [${a.audience.join(",")}] — ${a.summary}`);
  }
}

async function inspectUrl(url: string): Promise<void> {
  const res = await fetch(url);
  const html = await res.text();
  const win = new Window({ url });
  try {
    win.document.write(html);
    const snap = snapshotDom(win.document.body, win.document.title || url);
    console.log(formatSnapshot(snap, { status: res.status, url }));
  } finally {
    win.close();
  }
}

if (import.meta.main) {
  const rootDir = join(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const sub = args[0] ?? "map";
  if (sub === "map") {
    printFeatureMapSummary(rootDir);
  } else if (sub === "app") {
    const appId = args[1];
    if (!appId) {
      console.error(
        "Usage: node scripts/browse.ts app <shortName> [--role coordinator|resident|visitor] [--offline] [--click @e1] [--fill @e2=text]",
      );
      process.exit(1);
    }
    const roleIdx = args.indexOf("--role");
    const role = (roleIdx >= 0 ? args[roleIdx + 1] : "coordinator") as "coordinator" | "resident" | "visitor";
    const offline = args.includes("--offline");
    const steps = parseStepArgs(args.slice(2));
    const res = await inspectWorkshopApp({ rootDir, appId, role, offline, steps });
    console.log(
      formatSnapshot(res.snapshot, {
        app: appId,
        role,
        offline,
        units: res.activeUnitsBeforeDispose,
        leakedUnits: res.leakedUnitsAfterDispose,
        leakedSlots: res.leakedSlotsAfterDispose,
      }),
    );
    if (res.leakedUnitsAfterDispose > 0 || res.leakedSlotsAfterDispose > 0) process.exit(1);
    process.exit(0);
  } else if (sub === "url" && args[1]) {
    await inspectUrl(args[1]);
    process.exit(0);
  } else {
    console.error("Usage: node scripts/browse.ts <map | app <shortName> [...] | url <http-url>>");
    process.exit(1);
  }
}
