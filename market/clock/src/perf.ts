import type { ClockEntry } from "./model.ts";

export const VERSION = 1;
const MARKS = ["landing", "boot", "l10n", "open", "facts", "desk", "landed", "sw"] as const;

export type Group = "script" | "style" | "lang" | "image" | "api" | "doc" | "other";

const API = /^\/(\.well-known|hub|relay|near|ping|ai|log|l10n|stt|files|city|u|_node)(\/|$|\?)/;
const LANG = /\/assets\/(de|en|es|fr|hi|id|ja|ko|my|pt|ru|th|vi|zh-Hant|zh-Hant-HK)-[\w-]{8}\.js$/;

export function groupOf(path: string): Group {
  const rel = path.replace(/^https?:\/\/[^/]+/, "") || "/";
  const p = rel.split("?")[0] ?? "";
  if (API.test(rel)) return "api";
  if (LANG.test(p)) return "lang";
  if (/\.m?js$/.test(p)) return "script";
  if (/\.css$/.test(p)) return "style";
  if (/\.(png|jpe?g|gif|webp|svg|ico|avif)$/.test(p)) return "image";
  if (/\.html?$/.test(p) || p === "/" || !/\.\w+$/.test(p)) return "doc";
  return "other";
}

export const GROUPS: readonly Group[] = ["script", "style", "lang", "image", "api", "doc", "other"];

export interface Raw {
  readonly v?: number;
  readonly at: number;
  readonly path: string;
  readonly nav: RawNav | null;
  readonly paints: readonly (readonly [name: string, at: number])[];
  readonly lcp?: number | null;
  readonly marks: Readonly<Record<string, number>>;
  readonly res: readonly RawResource[];
  readonly tasks: readonly (readonly [start: number, duration: number])[] | null;
  readonly sw?: boolean;
  readonly env: Env;
}

export interface RawNav {
  readonly type: string;
  readonly proto: string;
  readonly worker: boolean;
  readonly dnsStart?: number;
  readonly dnsEnd?: number;
  readonly connectStart: number;
  readonly connectEnd: number;
  readonly tlsStart?: number;
  readonly requestStart: number;
  readonly responseStart: number;
  readonly responseEnd: number;
  readonly domReady?: number;
  readonly transfer?: number;
  readonly body?: number;
}

export interface RawResource {
  readonly path: string;
  readonly type: string;
  readonly start: number;
  readonly headers: number;
  readonly end: number;
  readonly transfer: number;
  readonly body: number;
  readonly proto?: string;
  readonly worker?: boolean;
}

export interface Env {
  readonly lang?: string;
  readonly cores?: number;
  readonly memory?: number;
  readonly screen?: readonly [width: number, height: number, ratio: number] | null;
  readonly net?: { readonly type: string; readonly rtt: number | null; readonly down: number | null; readonly save: boolean } | null;
  readonly standalone?: boolean;
  readonly ua?: string;
  readonly visits?: number;
  readonly build?: string;
  readonly usage?: number | null;
  readonly quota?: number | null;
}

export interface Part {
  n: number;
  net: number;
  bytes: number;
  body: number;
  groups: Partial<Record<Group, { n: number; bytes: number }>>;
}

export interface Check {
  readonly key: string;
  readonly unit: string;
  readonly max: number;
  readonly value: number | null;
  readonly ok: boolean | null;
}

export interface Boot {
  readonly v: number;
  readonly kind: "boot";
  readonly at: number;
  readonly path: string;
  readonly sw: boolean;
  readonly cold: boolean;
  readonly nav: {
    readonly type: string;
    readonly proto: string;
    readonly worker: boolean;
    readonly dns: number | null;
    readonly connect: number | null;
    readonly connEnd: number | null;
    readonly tls: number | null;
    readonly wait: number | null;
    readonly ttfb: number | null;
    readonly html: number | null;
    readonly domReady: number | null;
    readonly bytes: number;
  };
  readonly t: Readonly<Record<"paint" | "fcp" | "lcp" | (typeof MARKS)[number], number | null>>;
  readonly crit: Part;
  readonly after: Part;
  readonly api: { n: number; bytes: number };
  readonly top: readonly (readonly [path: string, bytes: number, start: number | null, took: number | null])[];
  readonly tasks: {
    readonly n: number;
    readonly total: number | null;
    readonly max: number | null;
    readonly beforeDesk: number | null;
  } | null;
  readonly env: Env;
  budget: readonly Check[];
}

export interface Probe {
  readonly v: number;
  readonly kind: "probe";
  readonly at: number;
  readonly rtt: number;
  readonly html: { readonly ms: number; readonly bytes: number };
  readonly wave: { readonly ms: number; readonly bytes: number; readonly n: number; readonly groups: Readonly<Record<string, number>> };
  readonly board: { readonly ms: number; readonly bytes: number };
  readonly rate: number | null;
  readonly env?: Env;
}

const r1 = (x: number | null | undefined): number | null => (x == null || Number.isNaN(x) ? null : Math.round(x));
const span = (a: number | undefined, b: number | undefined): number => (a !== undefined && b !== undefined && a > 0 && b >= a ? b - a : 0);
const bump = (g: Part["groups"], k: Group, bytes: number): void => {
  const had = g[k] ?? { n: 0, bytes: 0 };
  g[k] = had;
  had.n++;
  had.bytes += bytes;
};
const part = (): Part => ({ n: 0, net: 0, bytes: 0, body: 0, groups: {} });

export function summarize(raw: Raw): Boot {
  const nav: Partial<RawNav> = raw.nav || {};
  const marks = Object.fromEntries(MARKS.map((k) => [k, r1(raw.marks?.[k])])) as Record<(typeof MARKS)[number], number | null>;
  const paint = (name: string): number | null => r1((raw.paints || []).find((p) => p[0] === name)?.[1]);
  const gate = raw.marks?.open ?? raw.marks?.desk ?? Number.POSITIVE_INFINITY;
  const desk = raw.marks?.desk ?? Number.POSITIVE_INFINITY;
  const crit = part();
  const after = part();
  const top: [string, number, number | null, number | null][] = [];
  for (const x of raw.res || []) {
    const into = x.start < gate ? crit : after;
    const g = groupOf(x.path);
    const bytes = x.transfer || 0;
    into.n++;
    if (bytes > 0) into.net++;
    into.bytes += bytes;
    into.body += x.body || 0;
    bump(into.groups, g, bytes);
    if (bytes > 0) top.push([x.path, bytes, r1(x.start), r1(x.end - x.start)]);
  }
  top.sort((a, b) => b[1] - a[1]);
  const api = { n: 0, bytes: 0 };
  for (const x of raw.res || [])
    if (groupOf(x.path) === "api") {
      api.n++;
      api.bytes += x.transfer || 0;
    }
  const tasks = raw.tasks
    ? {
        n: raw.tasks.length,
        total: r1(raw.tasks.reduce((s, t) => s + t[1], 0)),
        max: r1(raw.tasks.reduce((m, t) => Math.max(m, t[1]), 0)),
        beforeDesk: r1(raw.tasks.filter((t) => t[0] < desk).reduce((s, t) => s + t[1], 0)),
      }
    : null;
  const rec: Boot = {
    v: VERSION,
    kind: "boot",
    at: raw.at,
    path: raw.path,
    sw: !!raw.sw,
    cold: crit.n > 0 && crit.net * 2 > crit.n,
    nav: {
      type: nav.type || "",
      proto: nav.proto || "",
      worker: !!nav.worker,
      dns: r1(span(nav.dnsStart, nav.dnsEnd)),
      connect: r1(span(nav.connectStart, nav.connectEnd)),
      connEnd: r1(nav.connectEnd !== undefined && nav.connectEnd > 0 ? nav.connectEnd : 0),
      tls: r1(nav.tlsStart !== undefined && nav.tlsStart > 0 ? span(nav.tlsStart, nav.connectEnd) : 0),
      wait: r1(span(nav.requestStart, nav.responseStart)),
      ttfb: r1(nav.responseStart),
      html: r1(nav.responseEnd),
      domReady: r1(nav.domReady),
      bytes: nav.transfer || 0,
    },
    t: { paint: paint("first-paint"), fcp: paint("first-contentful-paint"), lcp: r1(raw.lcp), ...marks },
    crit,
    after,
    api,
    top: top.slice(0, 8),
    tasks,
    env: raw.env || {},
    budget: [],
  };
  rec.budget = judge(rec);
  return rec;
}

interface Budget {
  readonly key: string;
  readonly when: "all" | "cold" | "warm";
  readonly unit: string;
  readonly max: number;
  readonly value: (r: Boot) => number | null;
}

export const BUDGETS: readonly Budget[] = [
  { key: "paint", when: "all", unit: "ms", max: 150, value: (r) => (r.t.paint != null && r.nav.html ? r.t.paint - r.nav.html : null) },
  { key: "desk", when: "cold", unit: "ms", max: 2000, value: (r) => (r.t.desk != null && r.nav.html ? r.t.desk - r.nav.html : null) },
  { key: "bytes", when: "cold", unit: "KB", max: 220, value: (r) => Math.round(r.crit.bytes / 1024) },
  { key: "deskWarm", when: "warm", unit: "ms", max: 800, value: (r) => r.t.desk },
  { key: "requests", when: "warm", unit: "", max: 2, value: (r) => r.crit.net },
  { key: "relay", when: "warm", unit: "KB", max: 80, value: (r) => Math.round(r.api.bytes / 1024) },
  { key: "tasks", when: "all", unit: "ms", max: 300, value: (r) => r.tasks?.beforeDesk ?? null },
];

export function judge(rec: Boot): Check[] {
  const out: Check[] = [];
  for (const b of BUDGETS) {
    if (b.when === "cold" && !rec.cold) continue;
    if (b.when === "warm" && rec.cold) continue;
    const value = b.value(rec);
    out.push({ key: b.key, unit: b.unit, max: b.max, value, ok: value == null ? null : value <= b.max });
  }
  return out;
}

export function spread(values: readonly unknown[]): { n: number; min: number; p50: number; p90: number; max: number } | null {
  const v = values.filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
  if (!v.length) return null;
  const at = (q: number): number => v[Math.min(v.length - 1, Math.floor(q * v.length))] as number;
  return { n: v.length, min: v[0] as number, p50: at(0.5), p90: at(0.9), max: v[v.length - 1] as number };
}

export const stampOf = (at: number): string => new Date(at).toISOString().slice(0, 16).replace(/[-:T]/g, "");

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
