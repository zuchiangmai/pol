/* 性能：一次打开城邦花了多久、下了多少，怎么算、算完合不合预算（水钟的界面插件里算）。
   水钟每次打开记一笔：
     rawFromPage()  在页面里取浏览器已经记着的原始数据（导航、资源、绘制、时间标记、长任务），只读，不发出去
     summarize(raw) 整理成一条记录（时刻都从打开页面算起，毫秒；字节是线上真的传了多少）
     judge(rec)     按 BUDGETS 逐项看，合不合预算
   时间标记是城邦自己打的（performance.mark）：
     sibian:landing 加载页开始画   sibian:boot 主包开始开机   sibian:l10n 译文就绪   sibian:open 放行启动
     sibian:facts   存着的记录都进了集合   sibian:desk 桌面挂上页面   sibian:landed 加载页让开   sibian:sw 离线缓存装上
   碰 performance、navigator 之前都在函数里，不在模块顶层。 */

export const VERSION = 1;
const MARKS = ["landing", "boot", "l10n", "open", "facts", "desk", "landed", "sw"] as const;

/** One kind of request, by what it is for. */
export type Group = "script" | "style" | "lang" | "image" | "api" | "doc" | "other";

/* 资源按用途分组：接口（中继、设计助手、日志链…）、语言包、脚本、样式、图片、页面、其它 */
/* pol：主机的接口都在 /.well-known/ 下（zu-recs、zu-diff、zu-live、zu-blob、zu-svc、rasl），也算接口 */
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

/** What the browser has measured of this opening, read and not sent anywhere. */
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

/** The device and its network, as the browser tells of them, and what the page knows itself (visits, build, storage). */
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

/** Requests of one part of an opening: how many, how many over the network, their bytes, by group. */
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

/** One page opening, summed up. */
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

/** One network test, as the clock keeps it (client/index.ts probe). */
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

/** The parts of the browser's Performance API and Navigator the measures read, as they are where they are. */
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

/* 页面里取原始数据。只用浏览器早就记着的东西；长任务、最大内容绘制要开一下观察器（buffered 取回开机时的） */
export async function rawFromPage(extra: Env = {}): Promise<Raw> {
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
    if (m.name.startsWith("sibian:") && !(m.name.slice(7) in marks)) marks[m.name.slice(7)] = m.startTime;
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

const r1 = (x: number | null | undefined): number | null => (x == null || Number.isNaN(x) ? null : Math.round(x));
const span = (a: number | undefined, b: number | undefined): number => (a !== undefined && b !== undefined && a > 0 && b >= a ? b - a : 0);
const bump = (g: Part["groups"], k: Group, bytes: number): void => {
  const had = g[k] ?? { n: 0, bytes: 0 };
  g[k] = had;
  had.n++;
  had.bytes += bytes;
};
const part = (): Part => ({ n: 0, net: 0, bytes: 0, body: 0, groups: {} });

/* 一条记录。crit 是放行启动（sibian:open）之前开始的请求：页面、主包、预载、样式、语言包、dsh 的两个脚本，
   开机离不开的就这些（没有这个标记就按桌面挂上那一刻）；after 是之后的——各应用的常驻部分、中继，桌面不等它们。
   net 是真走了网络的（离线缓存、浏览器缓存给的不算）。cold：关键路径上一大半走了网络，当作第一次来 */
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

/* 预算。when：cold 只看第一次来的（关键路径走网络），warm 只看回访（离线缓存给的），all 都看。
   value 算不出来（缺时间标记、浏览器不给长任务）就不评，记成 null。上限按 2026-09 的实测定：
   HTML 到手后 150 毫秒内出第一帧（加载页只靠 head 里的内联样式）；第一次来 HTML 到手后两秒内出桌面、
   关键路径 220 KB 以内；回访八百毫秒内出桌面、桌面出来之前最多两个请求走网络、中继数据 80 KB 以内；
   桌面出来之前的长任务合计 300 毫秒以内 */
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

/* 一段时间里的几条记录合起来看：各项的中位数和第 90 百分位（水钟的历次用） */
export function spread(values: readonly unknown[]): { n: number; min: number; p50: number; p90: number; max: number } | null {
  const v = values.filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
  if (!v.length) return null;
  const at = (q: number): number => v[Math.min(v.length - 1, Math.floor(q * v.length))] as number;
  return { n: v.length, min: v[0] as number, p50: at(0.5), p90: at(0.9), max: v[v.length - 1] as number };
}
