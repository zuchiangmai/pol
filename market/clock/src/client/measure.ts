// Browser measurement, probe, and CSV/JSON export helpers for `@pol-market/clock/client`.

import { PAGE_VERSION } from "@pol/ui/helpers";
import type { ClockEntry, ClockModel } from "../model.ts";
import type { Dump } from "./page.tsx";
import { type Env, groupOf, type Probe, rawFromPage, summarize } from "./perf.ts";

const SETTLE = 5000;
const ROUND = "/.well-known/pol-city";
const board = (city: string): string => `/.well-known/zu-recs?type=notice%2Fpost${city ? `&to=${encodeURIComponent(city)}` : ""}`;

export async function extras(): Promise<Env> {
  let visits = 0;
  let usage: number | null = null;
  let quota: number | null = null;
  try {
    visits = Number(localStorage.getItem("pol.visits") ?? localStorage.getItem("sibian-os:visits")) || 0;
  } catch {
    /* unavailable */
  }
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) {
      usage = est.usage ?? null;
      quota = est.quota ?? null;
    }
  } catch {
    /* unavailable */
  }
  return { visits, build: PAGE_VERSION, usage, quota };
}

const counted = (model: ClockModel, at: number): boolean => model.sources.log.getSnapshot().some((e) => e.kind === "boot" && e.at === at);

export function takeOnce(model: ClockModel): () => void {
  const at = Math.round(performance.timeOrigin);
  if (counted(model, at)) return () => {};
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const began = performance.now();
  const landed = (): boolean => performance.getEntriesByName("pol:landed").length > 0;
  const take = async (): Promise<void> => {
    if (!alive || counted(model, at)) return;
    try {
      await model.add({ ...summarize(await rawFromPage(await extras())) });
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

export async function probeOnce(city: string): Promise<Probe> {
  const nonce = Date.now().toString(36);
  const tag = (p: string): string => `${p}${p.includes("?") ? "&" : "?"}probe=${nonce}`;
  const entry = (url: string): PerformanceResourceTiming | undefined =>
    performance.getEntriesByName(new URL(url, location.origin).href).pop() as PerformanceResourceTiming | undefined;
  const get = async (p: string): Promise<{ path: string; ok: boolean; ms: number; bytes: number; wait: number | null }> => {
    const url = tag(p);
    const t0 = performance.now();
    const r = await fetch(url, { cache: "no-store", credentials: "same-origin" });
    const body = await r.arrayBuffer();
    const ms = performance.now() - t0;
    const e = entry(url);
    return {
      path: p,
      ok: r.ok,
      ms,
      bytes: e?.transferSize || e?.encodedBodySize || body.byteLength,
      wait: e && e.responseStart > 0 ? e.responseStart - e.requestStart : null,
    };
  };
  const rtts: number[] = [];
  for (let i = 0; i < 3; i++) {
    const x = await get(ROUND);
    rtts.push(x.wait ?? x.ms);
  }
  const html = await get("/");
  const wave = [
    ...new Set(
      [...document.querySelectorAll('link[rel="modulepreload"], link[rel="preload"][as="script"], link[rel="stylesheet"], script[src]')]
        .map((n) => n.getAttribute("href") || n.getAttribute("src") || "")
        .filter((h) => h.startsWith("/assets/")),
    ),
  ];
  const t0 = performance.now();
  const parts = await Promise.all(wave.map(get));
  const waveMs = performance.now() - t0;
  const waveBytes = parts.reduce((s, x) => s + x.bytes, 0);
  const notices = await get(board(city));
  const conn = (navigator as Navigator & { connection?: { effectiveType?: string; rtt?: number; downlink?: number; saveData?: boolean } })
    .connection;
  return {
    v: 1,
    kind: "probe",
    at: Date.now(),
    rtt: Math.round(Math.min(...rtts)),
    html: { ms: Math.round(html.ms), bytes: html.bytes },
    wave: {
      ms: Math.round(waveMs),
      bytes: waveBytes,
      n: parts.length,
      groups: Object.fromEntries(
        [...new Set(parts.map((x) => groupOf(x.path)))].map((g) => [
          g,
          parts.filter((x) => groupOf(x.path) === g).reduce((s, x) => s + x.bytes, 0),
        ]),
      ),
    },
    board: { ms: Math.round(notices.ms), bytes: notices.bytes },
    rate: waveMs > 0 ? Math.round(waveBytes / 1024 / (waveMs / 1000)) : null,
    env: {
      net: conn ? { type: conn.effectiveType || "", rtt: conn.rtt ?? null, down: conn.downlink ?? null, save: !!conn.saveData } : null,
      ...(await extras()),
    },
  };
}

export const stamp = (): string => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
type Row = Record<string, unknown> & { at: number; kind: string };
const pick = (r: Row, ...path: string[]): unknown => path.reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], r);
const kb = (bytes: unknown): unknown => (typeof bytes === "number" ? Math.round(bytes / 1024) : "");
const CSV: readonly (readonly [string, (r: Row) => unknown])[] = [
  ["at", (r) => new Date(r.at).toISOString()],
  ["kind", (r) => r.kind],
  ["cold", (r) => (r.kind === "boot" ? (r.cold ? 1 : 0) : "")],
  ["sw", (r) => (r.kind === "boot" ? (r.sw ? 1 : 0) : "")],
  ["connect_ms", (r) => pick(r, "nav", "connect")],
  ["ttfb_ms", (r) => pick(r, "nav", "ttfb")],
  ["html_ms", (r) => pick(r, "nav", "html")],
  ["paint_ms", (r) => pick(r, "t", "paint")],
  ["boot_ms", (r) => pick(r, "t", "boot")],
  ["desk_ms", (r) => pick(r, "t", "desk")],
  ["landed_ms", (r) => pick(r, "t", "landed")],
  ["crit_requests", (r) => pick(r, "crit", "n")],
  ["crit_network", (r) => pick(r, "crit", "net")],
  ["crit_kb", (r) => (r.crit ? kb(pick(r, "crit", "bytes")) : "")],
  ["relay_kb", (r) => (r.api ? kb(pick(r, "api", "bytes")) : "")],
  ["longtask_ms", (r) => pick(r, "tasks", "beforeDesk")],
  [
    "over_budget",
    (r) =>
      Array.isArray(r.budget)
        ? (r.budget as { ok?: unknown; key?: unknown }[])
            .filter((b) => b.ok === false)
            .map((b) => b.key)
            .join(" ")
        : "",
  ],
  ["rtt_ms", (r) => r.rtt],
  ["wave_ms", (r) => pick(r, "wave", "ms")],
  ["wave_kb", (r) => (r.wave ? kb(pick(r, "wave", "bytes")) : "")],
  ["rate_kbps", (r) => r.rate],
  ["board_kb", (r) => (r.board ? kb(pick(r, "board", "bytes")) : "")],
  ["net_type", (r) => pick(r, "env", "net", "type")],
  ["net_rtt", (r) => pick(r, "env", "net", "rtt")],
  ["net_down", (r) => pick(r, "env", "net", "down")],
  ["build", (r) => pick(r, "env", "build")],
];
const quote = (v: unknown): string => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export const csvOf = (list: readonly ClockEntry[]): string =>
  `${[CSV.map(([k]) => k).join(","), ...list.map((r) => CSV.map(([, f]) => quote(f(r))).join(","))].join("\n")}\n`;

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
    } catch {
      /* fallback */
    }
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
