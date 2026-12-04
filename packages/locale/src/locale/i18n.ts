export type Values = Readonly<Record<string, unknown>>;

export interface T {
  (src: string, values?: Values): string;
  readonly domain: string;
  id(src: string, ctx?: string): string;
}

export interface Layer {
  readonly domain: string;
  readonly locale: string;
  readonly tier: number;
  readonly entries?: Readonly<Record<string, string>>;
  readonly safe?: boolean;
  readonly builtin?: boolean;
  readonly at?: number;
}

export interface MetaDomain {
  readonly key?: readonly string[];
  readonly prev?: Readonly<Record<string, readonly string[]>>;
}

export type Meta = Readonly<Record<string, MetaDomain>>;

export interface ResolvedEntry {
  readonly text: string;
  readonly loc: string;
  readonly tier: number;
  readonly stale: boolean;
}

export type ResolvedDict = Map<string, Map<string, ResolvedEntry>>;

/** The language of the sentences written in the code. */
export const SOURCE = "en";
/** Simplified Chinese: a pack like any other, and where every Chinese chain ends (it has every sentence). */
export const HANS = "zh-Hans";
const PREF = "pol.langs";
const CACHE = "pol.l10n";
const LEGACY_PREF = "sibian-os:langs";
const OLD = "sibian-os:lang";
const LEGACY_CACHE = "sibian-os:l10n";
export const WORDS_EVENT = "pol:l10n";
export const PSEUDO = "en-XA";

const store = {
  get(k: string): string | null {
    try {
      return globalThis.localStorage?.getItem(k) ?? null;
    } catch {
      return null;
    }
  },
  set(k: string, v: string): void {
    try {
      globalThis.localStorage?.setItem(k, v);
    } catch {}
  },
  del(k: string): void {
    try {
      globalThis.localStorage?.removeItem(k);
    } catch {}
  },
};

export function hashId(src: string, ctx = ""): string {
  const s = ctx ? `${ctx}\u0004${src}` : src;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}

const RTL = new Set(["ar", "he", "fa", "ur", "ps", "sd", "ug", "yi", "dv", "ckb", "syr"]);

export function candidates(tag: string): string[] {
  let l: Intl.Locale;
  try {
    l = new Intl.Locale(tag);
  } catch {
    return [];
  }
  const code = l.language;
  if (code === "zh") {
    const m = l.maximize();
    if (m.script !== "Hant") return [HANS];
    const out: string[] = [];
    if (m.region && m.region !== "TW") out.push(`zh-Hant-${m.region}`);
    if (m.region === "MO") out.push("zh-Hant-HK");
    out.push("zh-Hant");
    return out;
  }
  const out: string[] = [];
  if (l.script && l.region) out.push(`${code}-${l.script}-${l.region}`);
  if (l.script) out.push(`${code}-${l.script}`);
  if (l.region) out.push(`${code}-${l.region}`);
  out.push(code);
  return out;
}

export function canon(tag: string): string {
  return candidates(tag)[0] || "";
}

export function chainOf(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of list) {
    if (p === PSEUDO) {
      if (!out.includes(PSEUDO)) out.push(PSEUDO);
      continue;
    }
    for (const c of candidates(p)) if (!out.includes(c)) out.push(c);
  }
  if (out.some((c) => c.startsWith("zh-Hant")) && !out.includes(HANS)) out.push(HANS);
  if (!out.includes(SOURCE)) out.push(SOURCE);
  return out;
}

export const dirOf = (tag: string): "ltr" | "rtl" => (RTL.has(String(tag).split("-")[0] ?? "") ? "rtl" : "ltr");

/** The interface's language when the browser names none (zumind 0185: a person who never picked one follows the browser). */
export const DEFAULT_LANG = "en";

function kept(): string[] | undefined {
  for (const key of [PREF, LEGACY_PREF]) {
    try {
      const v: unknown = JSON.parse(store.get(key) || "null");
      if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
    } catch {}
  }
  const old = store.get(OLD);
  if (old === "en") return ["en"];
  if (old === "zh") return [HANS];
  return undefined;
}

function browserLangs(): string[] {
  const nav = globalThis.navigator;
  return nav?.languages?.length ? [...nav.languages] : nav?.language ? [nav.language] : [DEFAULT_LANG];
}

/** The person's languages: the ones kept on this device, else the browser's (never picked, or picked following them). */
export function prefs(): string[] {
  const list = kept();
  return list?.length ? list : browserLangs();
}

/** Whether the person picked a language, or picked following the browser, on this device. */
export const chosen = (): boolean => store.get(PREF) != null || store.get(LEGACY_PREF) != null || store.get(OLD) != null;

/** Whether the browser's languages are followed: never picked, or picked following them (an empty list kept). */
export const followsBrowser = (): boolean => !kept()?.length;

/** Keeps the person's languages on this device: an empty list follows the browser; undefined forgets the choice. */
export function setPrefs(list: readonly string[] | undefined): void {
  store.del(OLD);
  store.del(LEGACY_PREF);
  for (const key of [LEGACY_CACHE, `${LEGACY_CACHE}-rev`, `${LEGACY_CACHE}-os`]) store.del(key);
  if (list) store.set(PREF, JSON.stringify(list));
  else store.del(PREF);
  store.del(CACHE);
  store.del(`${CACHE}-rev`);
  store.del(`${CACHE}-os`);
}

let CHAIN = chainOf(prefs());
export const chain = (): string[] => CHAIN;
export const lang = (): string => CHAIN[0] ?? SOURCE;
export const locale = (): string => (CHAIN[0] === PSEUDO ? "en" : (CHAIN[0] ?? SOURCE));

type Part =
  | string
  | { readonly k: "#" }
  | { readonly n: string; readonly k: "arg" }
  | { readonly n: string; readonly k: "number" | "date" | "time"; readonly style: string }
  | { readonly n: string; readonly k: "plural" | "select" | "selectordinal"; readonly opts: Record<string, Part[]> };

function parse(msg: string): Part[] {
  let i = 0;
  const fail = (why: string): never => {
    throw new Error(`${why} (at character ${i}): ${msg}`);
  };
  const ws = (): void => {
    while (i < msg.length && /\s/.test(msg[i] ?? "")) i++;
  };
  const word = (): string => {
    const s = i;
    while (i < msg.length && /[^\s,{}]/.test(msg[i] ?? "")) i++;
    return msg.slice(s, i);
  };
  function parts(inPlural: boolean, depth: number): Part[] {
    const out: Part[] = [];
    let text = "";
    const flush = (): void => {
      if (text) {
        out.push(text);
        text = "";
      }
    };
    while (i < msg.length) {
      const c = msg[i] ?? "";
      if (c === "'") {
        if (msg[i + 1] === "'") {
          text += "'";
          i += 2;
          continue;
        }
        const n = msg[i + 1];
        if (n === "{" || n === "}" || (inPlural && n === "#")) {
          const end = msg.indexOf("'", i + 1);
          if (end < 0) fail("an unclosed quote");
          text += msg.slice(i + 1, end).replace(/''/g, "'");
          i = end + 1;
          continue;
        }
        text += c;
        i++;
        continue;
      }
      if (c === "}") {
        if (depth === 0) fail("an extra }");
        break;
      }
      if (c === "#" && inPlural) {
        flush();
        out.push({ k: "#" });
        i++;
        continue;
      }
      if (c === "{") {
        flush();
        i++;
        out.push(arg());
        continue;
      }
      text += c;
      i++;
    }
    flush();
    return out;
  }
  function arg(): Part {
    ws();
    const n = word();
    if (!/^[A-Za-z_][\w]*$/.test(n)) fail("an invalid placeholder name");
    ws();
    if (msg[i] === "}") {
      i++;
      return { n, k: "arg" };
    }
    if (msg[i] !== ",") fail("a placeholder must be followed by , or }");
    i++;
    ws();
    const k = word();
    ws();
    if (k === "number" || k === "date" || k === "time") {
      let style = "";
      if (msg[i] === ",") {
        i++;
        ws();
        style = word();
        ws();
      }
      if (msg[i] !== "}") fail("a missing }");
      i++;
      return { n, k, style };
    }
    if (k !== "plural" && k !== "select" && k !== "selectordinal") {
      throw new Error(`Syntax error (at character ${i + 1}): unknown type ${k}`);
    }
    if (msg[i] !== ",") fail(`${k} must be followed by options`);
    i++;
    const opts: Record<string, Part[]> = {};
    for (;;) {
      ws();
      if (msg[i] === "}") {
        i++;
        break;
      }
      if (i >= msg.length) fail("a missing }");
      const key = word();
      if (!key) fail("an option without a name");
      if (key.startsWith("offset:")) continue;
      ws();
      if (msg[i] !== "{") fail(`option ${key} must be followed by {`);
      i++;
      opts[key] = parts(k !== "select", 1);
      if (msg[i] !== "}") fail(`option ${key} is not closed`);
      i++;
    }
    if (!opts.other) fail(`${k} needs an other option`);
    return { n, k, opts };
  }
  const out = parts(false, 0);
  if (i < msg.length) fail("an extra }");
  return out;
}

const PARSED = new Map<string, Part[]>();
const parsed = (msg: string): Part[] => {
  let p = PARSED.get(msg);
  if (!p) {
    p = parse(msg);
    if (PARSED.size > 4000) PARSED.clear();
    PARSED.set(msg, p);
  }
  return p;
};

type IntlCache = {
  DateTimeFormat: Map<string, Intl.DateTimeFormat>;
  NumberFormat: Map<string, Intl.NumberFormat>;
  PluralRules: Map<string, Intl.PluralRules>;
  ListFormat: Map<string, Intl.ListFormat>;
  RelativeTimeFormat: Map<string, Intl.RelativeTimeFormat>;
  DisplayNames: Map<string, Intl.DisplayNames>;
};

const INTL: IntlCache = {
  DateTimeFormat: new Map(),
  NumberFormat: new Map(),
  PluralRules: new Map(),
  ListFormat: new Map(),
  RelativeTimeFormat: new Map(),
  DisplayNames: new Map(),
};

function dtf(loc: string, opts?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${loc}|${JSON.stringify(opts || {})}`;
  let f = INTL.DateTimeFormat.get(k);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(loc, opts);
    } catch {
      f = new Intl.DateTimeFormat("en", opts);
    }
    INTL.DateTimeFormat.set(k, f);
  }
  return f;
}

function nf(loc: string, opts?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const k = `${loc}|${JSON.stringify(opts || {})}`;
  let f = INTL.NumberFormat.get(k);
  if (!f) {
    try {
      f = new Intl.NumberFormat(loc, opts);
    } catch {
      f = new Intl.NumberFormat("en", opts);
    }
    INTL.NumberFormat.set(k, f);
  }
  return f;
}

function pr(loc: string, opts?: Intl.PluralRulesOptions): Intl.PluralRules {
  const k = `${loc}|${JSON.stringify(opts || {})}`;
  let f = INTL.PluralRules.get(k);
  if (!f) {
    try {
      f = new Intl.PluralRules(loc, opts);
    } catch {
      f = new Intl.PluralRules("en", opts);
    }
    INTL.PluralRules.set(k, f);
  }
  return f;
}

function lf(loc: string, opts?: Intl.ListFormatOptions): Intl.ListFormat {
  const k = `${loc}|${JSON.stringify(opts || {})}`;
  let f = INTL.ListFormat.get(k);
  if (!f) {
    try {
      f = new Intl.ListFormat(loc, opts);
    } catch {
      f = new Intl.ListFormat("en", opts);
    }
    INTL.ListFormat.set(k, f);
  }
  return f;
}

function rtf(loc: string, opts?: Intl.RelativeTimeFormatOptions): Intl.RelativeTimeFormat {
  const k = `${loc}|${JSON.stringify(opts || {})}`;
  let f = INTL.RelativeTimeFormat.get(k);
  if (!f) {
    try {
      f = new Intl.RelativeTimeFormat(loc, opts);
    } catch {
      f = new Intl.RelativeTimeFormat("en", opts);
    }
    INTL.RelativeTimeFormat.set(k, f);
  }
  return f;
}

function dn(loc: string, opts: Intl.DisplayNamesOptions): Intl.DisplayNames {
  const k = `${loc}|${JSON.stringify(opts)}`;
  let f = INTL.DisplayNames.get(k);
  if (!f) {
    try {
      f = new Intl.DisplayNames(loc, opts);
    } catch {
      f = new Intl.DisplayNames("en", opts);
    }
    INTL.DisplayNames.set(k, f);
  }
  return f;
}

type DateStyle = "short" | "medium" | "long" | "full";
const DATE: Record<string, Intl.DateTimeFormatOptions> = {
  short: { dateStyle: "short" },
  medium: { dateStyle: "medium" },
  long: { dateStyle: "long" },
  full: { dateStyle: "full" },
};
const TIME: Record<string, Intl.DateTimeFormatOptions> = {
  short: { timeStyle: "short" },
  medium: { timeStyle: "medium" },
  long: { timeStyle: "long" },
  full: { timeStyle: "full" },
};

const zh = (loc: string): boolean => /^zh(-|$)/i.test(loc);

export function clockOpts(loc = locale()): Intl.DateTimeFormatOptions {
  const cycle = dtf(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23";
  return cycle === "h11" || cycle === "h12" || zh(loc)
    ? { hour: "numeric", minute: "2-digit" }
    : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
}

const HAN = /[㐀-鿿豈-﫿]/;
const LATIN = /[A-Za-z0-9]/;
const spaced = (loc: string, s: string): string =>
  zh(loc) ? s.replace(/([㐀-鿿豈-﫿])(?=[A-Za-z0-9])|([A-Za-z0-9])(?=[㐀-鿿豈-﫿])/g, "$1$2 ") : s;

function render(ps: readonly Part[], values: Values | undefined, loc: string, num: number | null): string {
  const gap = zh(loc);
  let s = "";
  let latinEnd = false;
  const put = (x: string): void => {
    if (gap && LATIN.test(x.charAt(0)) && HAN.test(s.slice(-1))) s += " ";
    s += x;
    latinEnd = gap && LATIN.test(x.slice(-1));
  };
  for (const p of ps) {
    if (typeof p === "string") {
      if (latinEnd && HAN.test(p.charAt(0))) s += " ";
      s += p;
      latinEnd = false;
      continue;
    }
    if (p.k === "#") {
      put(num == null ? "#" : nf(loc).format(num));
      continue;
    }
    const v = values?.[p.n];
    if (p.k === "arg") {
      put(v == null ? `{${p.n}}` : String(v));
      continue;
    }
    if (p.k === "number") {
      put(
        v == null
          ? ""
          : nf(loc, p.style === "percent" ? { style: "percent" } : p.style === "integer" ? { maximumFractionDigits: 0 } : undefined).format(
              Number(v),
            ),
      );
      continue;
    }
    if (p.k === "date" || p.k === "time") {
      put(
        v == null
          ? ""
          : dtf(
              loc,
              p.k === "date"
                ? DATE[p.style] || DATE.medium
                : p.style && p.style !== "short"
                  ? TIME[p.style] || clockOpts(loc)
                  : clockOpts(loc),
            ).format(new Date(v as string | number | Date)),
      );
      continue;
    }
    if (p.k === "select") {
      put(render(p.opts[String(v)] ?? p.opts.other ?? [], values, loc, num));
      continue;
    }
    if (p.k === "plural" || p.k === "selectordinal") {
      const n = Number(v);
      const exact = p.opts[`=${n}`];
      const cat = exact ? null : pr(loc, p.k === "selectordinal" ? { type: "ordinal" } : undefined).select(n);
      put(render(exact ?? (cat ? p.opts[cat] : undefined) ?? p.opts.other ?? [], values, loc, n));
    }
  }
  return s;
}

export function format(msg: string, values?: Values, loc = locale()): string {
  return render(parsed(msg), values, loc, null);
}

function shape(msg: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (ps: readonly Part[]): void => {
    for (const p of ps) {
      if (typeof p === "string" || p.k === "#") continue;
      out.set(p.n, p.k === "selectordinal" ? "plural" : p.k === "time" ? "date" : p.k);
      if ("opts" in p) for (const o of Object.values(p.opts)) walk(o);
    }
  };
  walk(parse(msg));
  return out;
}

export function check(src: string, text: string, max = 0): string | null {
  if (typeof text !== "string" || !text.trim()) return "空的";
  let a: Map<string, string>;
  let b: Map<string, string>;
  try {
    a = shape(src);
  } catch (e) {
    return `原文解析不了：${e instanceof Error ? e.message : String(e)}`;
  }
  try {
    b = shape(text);
  } catch (e) {
    return `解析不了：${e instanceof Error ? e.message : String(e)}`;
  }
  for (const n of a.keys()) if (!b.has(n)) return `少了占位符 {${n}}`;
  for (const n of b.keys()) if (!a.has(n)) return `多了占位符 {${n}}`;
  if (/<[a-z/!]/i.test(text) && !/<[a-z/!]/i.test(src)) return "带了 HTML";
  if (max && [...format(text, dummy(a))].length > max * 1.5) return "太长";
  return null;
}

const dummy = (sh: Map<string, string>): Record<string, string | number> =>
  Object.fromEntries([...sh].map(([n, k]) => [n, k === "date" ? 0 : k === "plural" || k === "number" ? 2 : "x"]));

const CLEAN_MAP: Record<string, string> = { "<": "‹", ">": "›", '"': "”", "`": "｀", "&": "＆" };
export const clean = (text: string): string => String(text).replace(/[<>"`&]/g, (c) => CLEAN_MAP[c] ?? c);

const ACCENT: Record<string, string> = {
  a: "á",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "é",
  f: "ƒ",
  g: "ĝ",
  h: "ĥ",
  i: "í",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  m: "ɱ",
  n: "ñ",
  o: "ó",
  p: "þ",
  q: "ǫ",
  r: "ŕ",
  s: "š",
  t: "ţ",
  u: "ú",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ý",
  z: "ž",
  A: "Á",
  B: "Ɓ",
  C: "Ç",
  D: "Ð",
  E: "É",
  F: "Ƒ",
  G: "Ĝ",
  H: "Ĥ",
  I: "Í",
  J: "Ĵ",
  K: "Ķ",
  L: "Ļ",
  M: "Ṁ",
  N: "Ñ",
  O: "Ó",
  P: "Þ",
  Q: "Ǫ",
  R: "Ŕ",
  S: "Š",
  T: "Ţ",
  U: "Ú",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ý",
  Z: "Ž",
};

export function pseudo(s: string): string {
  const body = [...s].map((c) => ACCENT[c] || c).join("");
  const pad = Math.max(1, Math.round([...s].length * 0.4));
  return `⟦${body} ${"·".repeat(pad)}⟧`;
}

export function resolve(chainList: readonly string[], layers: readonly Layer[], meta: Meta = {}): ResolvedDict {
  const out: ResolvedDict = new Map();
  const doms = new Set(layers.map((l) => l.domain));
  for (const d of doms) {
    const got = new Map<string, ResolvedEntry>();
    const keys = new Set(meta[d]?.key || []);
    const prev = meta[d]?.prev || {};
    const mine = layers.filter((l) => l.domain === d).sort((a, b) => a.tier - b.tier || (b.at || 0) - (a.at || 0));
    for (const loc of packsFor(chainList)) {
      const here = new Map<string, ResolvedEntry>();
      for (const l of mine) {
        if (l.locale !== loc) continue;
        for (const [id, text] of Object.entries(l.entries || {})) {
          if (here.has(id) || typeof text !== "string" || !text) continue;
          if (keys.has(id) && !l.safe) continue;
          here.set(id, { text: l.tier === 4 && l.builtin ? text : clean(text), loc, tier: l.tier, stale: false });
        }
      }
      for (const [id, e] of here) if (!got.has(id)) got.set(id, e);
      if (loc === SOURCE) continue;
      for (const [id, olds] of Object.entries(prev)) {
        if (got.has(id)) continue;
        const old = olds.map((o) => here.get(o)).find((e) => e && (!keys.has(id) || e.tier !== 5));
        if (old) got.set(id, { ...old, stale: true });
      }
    }
    out.set(d, got);
  }
  return out;
}

/** The chain's languages whose packs are read: up to Simplified Chinese or English, whichever comes first, included. */
export function packsFor(chainList: readonly string[]): string[] {
  const stop = chainList.findIndex((loc) => loc === HANS || loc === SOURCE);
  return stop < 0 ? [...chainList] : chainList.slice(0, stop + 1);
}

const CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** The language a sentence of the code is formatted in: Chinese for one still written in Chinese (Han or full-width marks), else the source's. */
export const sourceLang = (src: string): string => (CJK.test(src) ? HANS : SOURCE);

let DICT: ResolvedDict = new Map();
const WORDS_LISTENERS = new Set<() => void>();

export function onWordsChange(listener: () => void): () => void {
  WORDS_LISTENERS.add(listener);
  return () => {
    WORDS_LISTENERS.delete(listener);
  };
}

export function use(dict: ResolvedDict, { save = true, rev = "" }: { save?: boolean; rev?: string } = {}): void {
  DICT = dict;
  if (save) {
    const plain: Record<string, Record<string, [string, string, number, number]>> = {};
    for (const [d, m] of dict) plain[d] = Object.fromEntries([...m].map(([id, e]) => [id, [e.text, e.loc, e.stale ? 1 : 0, e.tier]]));
    store.set(CACHE, JSON.stringify({ chain: CHAIN.join(","), rev, dict: plain }));
    store.set(`${CACHE}-rev`, rev);
    store.set(`${CACHE}-os`, JSON.stringify(plain.os || {}));
  }
  page();
  if (typeof globalThis.dispatchEvent === "function") {
    try {
      globalThis.dispatchEvent(new Event(WORDS_EVENT));
    } catch {}
  } else {
    for (const listener of [...WORDS_LISTENERS]) listener();
  }
}

function fromCache(): void {
  try {
    const c = JSON.parse(store.get(CACHE) || "null") as {
      chain?: string;
      dict?: Record<string, Record<string, [string, string, number, number]>>;
    } | null;
    if (!c || c.chain !== CHAIN.join(",") || !c.dict) return;
    DICT = new Map(
      Object.entries(c.dict).map(([d, m]) => [
        d,
        new Map(Object.entries(m).map(([id, [text, loc, stale, tier]]) => [id, { text, loc, stale: !!stale, tier }])),
      ]),
    );
  } catch {}
}
fromCache();

export async function applyPrefs(list: readonly string[]): Promise<void> {
  setPrefs(list);
  CHAIN = chainOf(chosen() ? prefs() : list.length ? list : browserLangs());
  try {
    const { bootL10n } = await import("./l10n/load.ts");
    await bootL10n();
  } catch (e) {
    use(new Map(), { save: false });
    throw e;
  }
}

function page(): void {
  const el = globalThis.document?.documentElement;
  if (!el) return;
  const l = lang() === PSEUDO ? "en" : lang();
  if (el.lang !== l) el.lang = l;
  if (el.dir !== dirOf(l)) el.dir = dirOf(l);
}
page();

export const dictOf = (d: string): Record<string, [string, string]> =>
  Object.fromEntries([...(DICT.get(d) || [])].map(([id, e]) => [id, [e.text, e.loc === PSEUDO ? "en" : e.loc]]));

export function domain(d: string): T {
  const ids = new Map<string, string>();
  const t = ((src: string, values?: Values): string => {
    const ctx = typeof values?.$ctx === "string" ? values.$ctx : "";
    const k = `${ctx}\u0004${src}`;
    let id = ids.get(k);
    if (!id) {
      id = hashId(src, ctx);
      ids.set(k, id);
    }
    const hit = DICT.get(d)?.get(id);
    let s: string;
    try {
      s = hit ? format(hit.text, values, hit.loc === PSEUDO ? "en" : hit.loc) : format(src, values, sourceLang(src));
    } catch {
      try {
        s = format(src, values, sourceLang(src));
      } catch {
        s = src;
      }
    }
    return CHAIN[0] === PSEUDO ? pseudo(s) : s;
  }) as T;
  Object.defineProperty(t, "domain", { value: d });
  Object.defineProperty(t, "id", { value: (src: string, ctx = "") => hashId(src, ctx) });
  return t;
}

const SELF_LANGUAGE: Readonly<Record<string, string>> = {
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  "zh-Hant-HK": "繁體中文（香港）",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  th: "ไทย",
  my: "မြန်မာ",
  hi: "हिन्दी",
  id: "Bahasa Indonesia",
  vi: "Tiếng Việt",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  pt: "Português",
  ru: "Русский",
};

export const fmt = {
  date: (d: number | Date, style: DateStyle = "medium"): string => dtf(locale(), DATE[style] || DATE.medium).format(new Date(d)),
  time: (d: number | Date, style: DateStyle = "short"): string =>
    style === "short" || !TIME[style] ? fmt.clock(d) : dtf(locale(), TIME[style]).format(new Date(d)),
  clock: (d: number | Date, timeZone?: string): string =>
    dtf(locale(), timeZone ? { ...clockOpts(), timeZone } : clockOpts()).format(new Date(d)),
  dateTime: (d: number | Date, opts?: Intl.DateTimeFormatOptions): string =>
    dtf(locale(), opts || { year: "numeric", month: "short", day: "numeric", ...clockOpts() }).format(new Date(d)),
  dateRange(a: number, b: number, style: DateStyle = "medium"): string {
    const f = dtf(locale(), DATE[style] || DATE.medium);
    return typeof f.formatRange === "function"
      ? f.formatRange(new Date(a), new Date(Math.max(a, b)))
      : `${f.format(new Date(a))} – ${f.format(new Date(b))}`;
  },
  stamp: (d: number | Date): string => dtf(locale(), { month: "numeric", day: "numeric", ...clockOpts() }).format(new Date(d)),
  number: (n: number, opts?: Intl.NumberFormatOptions): string => {
    const loc = locale();
    const s = nf(loc, opts).format(n);
    return opts?.style === "unit" ? spaced(loc, s) : s;
  },
  list: (items: readonly unknown[], type: "conjunction" | "disjunction" | "unit" = "conjunction"): string =>
    lf(locale(), { type }).format(items.map(String)),
  bytes: (n: number): string =>
    n >= 1e6
      ? fmt.number(n / 1e6, { style: "unit", unit: "megabyte", unitDisplay: "short", maximumFractionDigits: 1 })
      : fmt.number(Math.max(1, Math.ceil(n / 1000)), { style: "unit", unit: "kilobyte", unitDisplay: "short" }),
  ago(t: number, now = Date.now()): string {
    const s = Math.round((t - now) / 1000);
    const a = Math.abs(s);
    const loc = locale();
    const r = rtf(loc, { numeric: "auto" });
    const say = (n: number, unit: Intl.RelativeTimeFormatUnit): string => spaced(loc, r.format(n, unit));
    if (a < 45) return say(0, "second");
    if (a < 3600) return say(Math.round(s / 60), "minute");
    if (a < 86400) return say(Math.round(s / 3600), "hour");
    if (a < 86400 * 30) return say(Math.round(s / 86400), "day");
    if (a < 86400 * 365) return say(Math.round(s / (86400 * 30)), "month");
    return say(Math.round(s / (86400 * 365)), "year");
  },
  language(tag: string, inLang = tag): string {
    const c = canon(tag) || tag;
    const target = inLang === PSEUDO ? "en" : canon(inLang) || inLang;
    if (target === c && SELF_LANGUAGE[c]) return SELF_LANGUAGE[c];
    if (c === "zh-Hant-HK") {
      if (target === "zh-Hans") return "繁体中文（香港）";
      if (target.startsWith("zh-Hant")) return "繁體中文（香港）";
      if (target === "en" || target.startsWith("en-")) return "Traditional Chinese (Hong Kong)";
    }
    try {
      return dn(target, { type: "language" }).of(tag) || SELF_LANGUAGE[c] || tag;
    } catch {
      return SELF_LANGUAGE[c] || tag;
    }
  },
};
