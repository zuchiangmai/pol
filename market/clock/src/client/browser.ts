import type { Source } from "@pol/app-kit";
import { PAGE_VERSION } from "@pol/ui/helpers";
import type { ClockEntry } from "../model.ts";
import { type Env, type Raw, summarize, VERSION } from "../perf.ts";
import type { Dump } from "./page.tsx";

const SETTLE = 5000;

interface Browser {
  readonly performance: Performance;
  readonly navigator?: Navigator & {
    readonly connection?: { effectiveType?: string; rtt?: number; downlink?: number; saveData?: boolean };
    readonly deviceMemory?: number;
    readonly userAgentData?: { brands: { brand: string; version: string }[]; mobile: boolean };
  };
  readonly location?: Location;
  readonly screen?: Screen;
  readonly devicePixelRatio?: number;
  matchMedia?(query: string): MediaQueryList;
}

async function extras(): Promise<Env> {
  let visits = 0;
  let usage: number | null = null;
  let quota: number | null = null;
  try {
    visits = Number(localStorage.getItem("pol.visits") ?? localStorage.getItem("sibian-os:visits")) || 0;
  } catch {}
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) {
      usage = est.usage ?? null;
      quota = est.quota ?? null;
    }
  } catch {}
  return { visits, build: PAGE_VERSION, usage, quota };
}

async function rawFromPage(extra: Env): Promise<Raw> {
  const g: Browser = {
    performance: globalThis.performance,
    ...(globalThis.navigator ? { navigator: globalThis.navigator as NonNullable<Browser["navigator"]> } : {}),
    ...(globalThis.location ? { location: globalThis.location } : {}),
    ...(globalThis.screen ? { screen: globalThis.screen } : {}),
    ...(globalThis.devicePixelRatio !== undefined ? { devicePixelRatio: globalThis.devicePixelRatio } : {}),
    ...(typeof globalThis.matchMedia === "function" ? { matchMedia: (q: string) => globalThis.matchMedia(q) } : {}),
  };
  const P = g.performance;
  const observe = (type: string): Promise<PerformanceEntry[] | null> =>
    new Promise((done) => {
      const out: PerformanceEntry[] = [];
      try {
        const po = new PerformanceObserver((l) => {
          for (const e of l.getEntries()) out.push(e);
        });
        po.observe({ type, buffered: true });
        setTimeout(() => {
          po.disconnect();
          done(out);
        }, 60);
      } catch {
        done(null);
      }
    });
  const [tasks, lcps] = await Promise.all([observe("longtask"), observe("largest-contentful-paint")]);
  const nav = P.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const marks: Record<string, number> = {};
  for (const m of P.getEntriesByType("mark"))
    if (m.name.startsWith("pol:") && !(m.name.slice(4) in marks)) marks[m.name.slice(4)] = m.startTime;
  const origin = g.location?.origin || "";
  const conn = g.navigator?.connection;
  const agent = g.navigator?.userAgentData;
  return {
    v: VERSION,
    at: Math.round(P.timeOrigin),
    path: g.location?.pathname || "",
    nav: nav
      ? {
          type: nav.type,
          proto: nav.nextHopProtocol,
          worker: nav.workerStart > 0,
          dnsStart: nav.domainLookupStart,
          dnsEnd: nav.domainLookupEnd,
          connectStart: nav.connectStart,
          connectEnd: nav.connectEnd,
          tlsStart: nav.secureConnectionStart,
          requestStart: nav.requestStart,
          responseStart: nav.responseStart,
          responseEnd: nav.responseEnd,
          domReady: nav.domContentLoadedEventEnd,
          transfer: nav.transferSize,
          body: nav.encodedBodySize,
        }
      : null,
    paints: P.getEntriesByType("paint").map((p) => [p.name, p.startTime] as const),
    lcp: lcps?.length ? (lcps[lcps.length - 1]?.startTime ?? null) : null,
    marks,
    res: (P.getEntriesByType("resource") as PerformanceResourceTiming[]).map((e) => ({
      path: e.name.startsWith(origin) ? e.name.slice(origin.length) : e.name,
      type: e.initiatorType,
      start: e.startTime,
      headers: e.responseStart,
      end: e.responseEnd,
      transfer: e.transferSize,
      body: e.encodedBodySize,
      proto: e.nextHopProtocol,
      worker: e.workerStart > 0,
    })),
    tasks: tasks ? tasks.map((e) => [e.startTime, e.duration] as const) : null,
    sw: !!g.navigator?.serviceWorker?.controller,
    env: {
      lang: g.navigator?.language || "",
      cores: g.navigator?.hardwareConcurrency || 0,
      memory: g.navigator?.deviceMemory || 0,
      screen: g.screen ? [g.screen.width, g.screen.height, g.devicePixelRatio || 1] : null,
      net: conn ? { type: conn.effectiveType || "", rtt: conn.rtt ?? null, down: conn.downlink ?? null, save: !!conn.saveData } : null,
      standalone: !!g.matchMedia?.("(display-mode: standalone)").matches,
      ua: agent
        ? agent.brands.map((b) => `${b.brand} ${b.version}`).join(", ") + (agent.mobile ? " · mobile" : "")
        : (g.navigator?.userAgent || "").slice(0, 160),
      ...extra,
    },
  };
}

const counted = (log: Source<readonly ClockEntry[]>, at: number): boolean =>
  log.getSnapshot().some((e) => e.kind === "boot" && e.at === at);

export function takeOnce(
  log: Source<readonly ClockEntry[]>,
  recordBoot: (payloadJson: string, at: number) => Promise<unknown>,
): () => void {
  const at = Math.round(performance.timeOrigin);
  if (counted(log, at)) return () => {};
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const began = performance.now();
  const landed = (): boolean => performance.getEntriesByName("pol:landed").length > 0;
  const take = async (): Promise<void> => {
    if (!alive || counted(log, at)) return;
    try {
      const boot = summarize(await rawFromPage(await extras()));
      await recordBoot(JSON.stringify(boot), boot.at);
    } catch (e) {
      console.error(e);
    }
  };
  const wait = (): void => {
    if (!alive) return;
    if (landed() || performance.now() - began > 30000) timer = setTimeout(take, SETTLE);
    else timer = setTimeout(wait, 300);
  };
  wait();
  return () => {
    alive = false;
    clearTimeout(timer);
  };
}

const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

export function save(name: string, text: string, type: string): Dump | undefined {
  if (framed()) return { name, text };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return undefined;
}

export async function copy(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
  const was = document.activeElement;
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  if (was instanceof HTMLElement) was.focus({ preventScroll: true });
  return ok;
}
