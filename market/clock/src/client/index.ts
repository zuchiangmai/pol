// 水钟's interface plugin, as DeepSeek Harness writes one: it injects the slot
// registry and the model the door provides for the app, and registers the
// app's page under its name in `main`. What touches the browser is here, in
// `apply`, not in a component (dsh's interface adapter; zumind 0160): taking
// this opening's measures, the network test (fetch, Navigator.connection),
// the visits the loading page counted (localStorage), writing a file to
// download, the clipboard. The page is given them as a source (`probing`) and
// actions, and draws.
//
// What is pol's, not V0.2's:
// - This opening is measured once the plugin is up, which is once the app is
//   up, at each opening of the page: V0.2 measured each opening as the clock
//   came up. One page is counted once (the app knows the openings it was given).
// - The build is the version of the page (@pol/ui's), the revision its language
//   packs are cached by.
// - The network test asks pol's page and host: the round trip is
//   /.well-known/pol-city (the host's smallest answer), the bulletin board is
//   the city's notice/post records from /.well-known/zu-recs (V0.2: /hub/ev:board).

import { cell } from "@pol/app-kit";
import type { CityService } from "@pol/device";
import { PAGE_VERSION } from "@pol/ui/kit";
import type { Context } from "cordis";
import type { ClockEntry, ClockModel } from "../model.ts";
import { type ClockFace, ClockPage, type Dump } from "./page.tsx";
import { type Env, groupOf, type Probe, rawFromPage, summarize } from "./perf.ts";

export const inject = ["slots", "model.clock"];

const SETTLE = 5000; // 加载页让开以后再等这么久：中继的第一批、各应用的代码都到了才记
const ROUND = "/.well-known/pol-city";
const board = (city: string): string => `/.well-known/zu-recs?type=notice%2Fpost${city ? `&to=${encodeURIComponent(city)}` : ""}`;

/* 页面上已经知道的几样：第几次打开（加载页记的）、本机存储用了多少。pol: build is the version of the page */
async function extras(): Promise<Env> {
  let visits = 0;
  let usage: number | null = null;
  let quota: number | null = null;
  try {
    visits = Number(localStorage.getItem("sibian-os:visits")) || 0;
  } catch {
    /* 读不到就不写 */
  }
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) {
      usage = est.usage ?? null;
      quota = est.quota ?? null;
    }
  } catch {
    /* 同上 */
  }
  return { visits, build: PAGE_VERSION, usage, quota };
}

/** Whether this opening is one the log holds already. */
const counted = (model: ClockModel, at: number): boolean => model.sources.log.getSnapshot().some((e) => e.kind === "boot" && e.at === at);

/* 这一次打开：加载页让开、再等一会儿才记；这一页已经记过就不记。返回取消 */
export function takeOnce(model: ClockModel): () => void {
  const at = Math.round(performance.timeOrigin);
  if (counted(model, at)) return () => {};
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const began = performance.now();
  const landed = (): boolean => performance.getEntriesByName("sibian:landed").length > 0;
  const take = async (): Promise<void> => {
    if (!alive || counted(model, at)) return;
    try {
      await model.add(summarize(await rawFromPage(await extras())) as unknown as ClockEntry);
    } catch (e) {
      console.error(e);
    }
  };
  const wait = (): void => {
    if (!alive) return;
    /* 加载页半分钟还没让开也照样记，只是没有「落地」 */
    if (landed() || performance.now() - began > 30000) timer = setTimeout(take, SETTLE);
    else timer = setTimeout(wait, 300);
  };
  wait();
  return () => {
    alive = false;
    clearTimeout(timer);
  };
}

/* 测一次网络：往返（三次很小的请求取最快的）、首页、第一波（这一页 head 里预载的那几个文件，一起取）、公告栏。
   连接已经建好了，量的是往返和带宽，不含建连；建连要多久看「这一次」的连接那一段 */
async function probeOnce(city: string): Promise<Probe> {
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

/* 导出：JSON 是原样的每一笔；CSV 每笔一行，打开、测网络的列合在一张表里 */
const stamp = (): string => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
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
  `${[CSV.map(([k]) => k).join(","), ...list.map((r) => CSV.map(([, f]) => quote(f(r as unknown as Row))).join(","))].join("\n")}\n`;

/** Whether the page is in a frame, where a browser does not let it download. */
const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

/** Downloads `text` as a file named `name`; in a frame, answers it to be shown and copied instead. */
function save(name: string, text: string, type: string): Dump | undefined {
  if (framed()) return { name, text };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return undefined;
}

/* 写剪贴板。浏览器的剪贴板接口不让写时（App 里的 WebView 常这样，文档没拿到焦点时也会），同一下点击里改用老办法：
   一格看不见的只读文本框，选中、execCommand("copy")。两样都不行才回 false，由页面选中那一段字，请本人自己复制 */
async function copy(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 换老办法 */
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

export function apply(ctx: Context): void {
  const model = ctx["model.clock"];
  const probing = cell(false);
  ctx.effect(() => takeOnce(model), "clock.take");
  const face: ClockFace = {
    hooks: { log: model.sources.log, probing },
    async probe() {
      if (probing.getSnapshot()) return;
      probing.set(true);
      try {
        await model.add((await probeOnce((ctx.get("city") as CityService | undefined)?.now().did ?? "")) as unknown as ClockEntry);
      } finally {
        probing.set(false);
      }
    },
    exportJson: () => save(`sibian-clock-${stamp()}.json`, JSON.stringify(model.sources.log.getSnapshot(), null, 1), "application/json"),
    exportCsv: () => save(`sibian-clock-${stamp()}.csv`, csvOf(model.sources.log.getSnapshot()), "text/csv"),
    copy,
    clear: model.clear,
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "clock", locale: "clock", inject: () => face }, ClockPage));
}
