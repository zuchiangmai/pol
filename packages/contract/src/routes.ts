import { isHandle, normalizeHandle } from "@pol/zu";
import { appId, isCityBoard, RESERVED_NAMES, SHORT_NAME } from "./market.ts";

/** The page that draws an address nothing answers to. */
export const MISSING_PAGE = "shell.missing";
/** The page that draws an installed app's data tree when it has no React page of its own. */
export const APP_PAGE = "shell.app";
/** The page that opens an uninstalled app on demand when a deep link names it. */
export const OPENING_PAGE = "workshop.opening";

const SERVED = ["/.well-known/", "/directory/", "/@"] as const;

/** The path an old #/ address stands for (#/push is /push); undefined when the hash is not one. */
export function legacyPath(hash: string): string | undefined {
  return hash.startsWith("#/") ? hash.slice(1) : undefined;
}

/**
 * Whether a click on a link to `href` stays in the shell: the same origin, a
 * path the shell draws, opened in this window with no modifier key. Anything
 * else is left to the browser.
 */
export function keepsInShell(
  href: URL,
  here: URL,
  click: { button: number; modified: boolean; target: string; download: boolean },
): boolean {
  if (click.button !== 0 || click.modified || click.download) return false;
  if (click.target !== "" && click.target !== "_self") return false;
  if (href.origin !== here.origin) return false;
  return !SERVED.some((prefix) => href.pathname.startsWith(prefix));
}

/** Which page draws a path: an exact route, else the longest prefix it starts with, else the fallback. */
export function pageFor<P>(path: string, exact: Readonly<Record<string, P>>, prefixed: readonly (readonly [string, P])[], fallback: P): P {
  if (Object.hasOwn(exact, path)) return exact[path] as P;
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (Object.hasOwn(exact, trimmed)) return exact[trimmed] as P;
  return longestPrefix(path, prefixed)?.[1] ?? fallback;
}

/**
 * The longest of the prefixes that `path` starts with, and what it leads to; undefined when none does. Which one
 * answers does not depend on the order the prefixes came in: /settings/log/ answers before /settings/ whichever page
 * registered first.
 */
export function longestPrefix<P>(path: string, prefixed: readonly (readonly [string, P])[]): readonly [string, P] | undefined {
  let best: readonly [string, P] | undefined;
  for (const entry of prefixed) {
    if (path.startsWith(entry[0]) && (best === undefined || entry[0].length > best[0].length)) best = entry;
  }
  return best;
}

/**
 * What follows a page's address, each part decoded: "a%20b/c" is "a b/c". A part that is no well-formed escape stays
 * as it is. A page that hands `rest` to its entry as `sub` hands it so.
 */
export function decodedRest(rest: string): string {
  return rest
    .split("/")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    })
    .join("/");
}

/** A page of the shell: how it is drawn, and its name for the tab and for screen readers (undefined: the city's own name). */
export interface Route<D> {
  readonly draw: D;
  readonly title: (path: string) => string | undefined;
}

/** The tab's title: the page's name and the city's, or the city's alone on the desktop. */
export function documentTitle(page: string | undefined, city: string): string {
  return page === undefined || page === "" || page === city ? city : `${page} · ${city}`;
}

/**
 * The title of the city's home page: its name, then its tagline when it has one (zumind 0180), written as
 * "name — tagline". The host writes it into the head (@pol/city-head) and the layout into the tab.
 */
export function homeTitle(name: string, tagline: string | undefined): string {
  const line = tagline?.trim() ?? "";
  return line === "" ? name : `${name} — ${line}`;
}

/** Where a page was scrolled to, kept in its history entry so going back returns there. */
export function scrollOf(state: unknown): number {
  const y = (state as { y?: unknown } | null)?.y;
  return typeof y === "number" && Number.isFinite(y) && y > 0 ? y : 0;
}

/** A path on this site: one slash, then anything. Only isSafeInternalRoute says a string is one. */
export type InternalRoute = `/${string}`;

/** The longest return point a page carries, in characters. */
export const INTERNAL_ROUTE_MAX = 2048;

const NAMED_SCHEME = /(?:^|[^a-z0-9+.-])(?:javascript|vbscript|data|file|blob|https?):/i;

const isLetter = (code: number): boolean => (code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a);
const isSchemeChar = (code: number): boolean =>
  isLetter(code) || (code >= 0x30 && code <= 0x39) || code === 0x2b || code === 0x2e || code === 0x2d;

const hasAuthority = (text: string): boolean => {
  for (let at = text.indexOf("://"); at >= 0; at = text.indexOf("://", at + 3)) {
    for (let i = at - 1; i >= 0 && isSchemeChar(text.charCodeAt(i)); i--) if (isLetter(text.charCodeAt(i))) return true;
  }
  return false;
};

const unsafeChar = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 || code === 0x5c) return true;
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) return true;
    if (code === 0x061c || code === 0xfeff) return true;
  }
  return false;
};

const pathOf = (text: string): string => {
  const cut = text.search(/[?#]/);
  return cut < 0 ? text : text.slice(0, cut);
};

const plainPath = (path: string): boolean => !path.includes("//") && path.split("/").every((part) => part !== "." && part !== "..");

const plain = (text: string): boolean =>
  !text.startsWith("//") && !unsafeChar(text) && !NAMED_SCHEME.test(text) && !hasAuthority(text) && plainPath(pathOf(text));

/**
 * Whether `value` is a path on this site that is safe to go to: it starts with one slash, not `//` or `/\`, holds no
 * scheme (`http:`, `javascript:`…), no backslash, no control, line-break, zero-width or bidi character, and its path
 * has no empty, `.` or `..` segment, as written or once decoded; and it is at most INTERNAL_ROUTE_MAX characters long.
 * Its time is linear in its length.
 */
export function isSafeInternalRoute(value: string | null | undefined): value is InternalRoute {
  if (typeof value !== "string" || value.length > INTERNAL_ROUTE_MAX || !value.startsWith("/")) return false;
  if (!plain(value)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }
  return plain(decoded);
}

/**
 * `target` with `?from=` set to `from`, the rest of its query and its hash kept. An unsafe `from`, or one that would make
 * the address longer than INTERNAL_ROUTE_MAX, is left off (and an old one taken away); an unsafe `target` throws a
 * RangeError, as it is the caller's mistake.
 */
export function withFrom(target: InternalRoute, from: InternalRoute): InternalRoute {
  if (!isSafeInternalRoute(target)) throw new RangeError("withFrom: the target is not a safe internal route");
  const hashAt = target.indexOf("#");
  const head = hashAt < 0 ? target : target.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : target.slice(hashAt);
  const queryAt = head.indexOf("?");
  const path = queryAt < 0 ? head : head.slice(0, queryAt);
  const params = new URLSearchParams(queryAt < 0 ? "" : head.slice(queryAt + 1));
  const build = (): string => {
    const query = params.toString();
    return `${path}${query === "" ? "" : `?${query}`}${hash}`;
  };
  if (isSafeInternalRoute(from)) params.set("from", from);
  else params.delete("from");
  const out = build();
  if (isSafeInternalRoute(out)) return out;
  params.delete("from");
  const bare = build();
  if (isSafeInternalRoute(bare)) return bare;
  return isSafeInternalRoute(path) ? path : "/";
}

/** The first `from` in a query (`?from=…` or `from=…`) when it is a safe internal route; `fallback` otherwise. */
export function readSafeFrom(search: string, fallback: InternalRoute): InternalRoute {
  const from = new URLSearchParams(search).get("from");
  return isSafeInternalRoute(from) ? from : fallback;
}

/** What the shell keeps in a history entry: where it was opened from, and where it was scrolled to when left. */
export interface Entry {
  readonly from?: string;
  readonly y?: number;
}

const entryOf = (state: unknown): Entry => (state !== null && typeof state === "object" ? (state as Entry) : {});

/** The address this entry was opened from; undefined for a page opened from outside the shell. */
export function cameFrom(state: unknown): string | undefined {
  const from = entryOf(state).from;
  return typeof from === "string" && from.startsWith("/") ? from : undefined;
}

/** The entry being left, with where it was scrolled to; where it came from stays. */
export function leaving(state: unknown, y: number): Entry {
  return { ...entryOf(state), y };
}

/** A new entry, opened from `from`. */
export function arriving(from: string): Entry {
  return { from };
}

/** The bar's back button: one step back when the page was opened from another of the shell's pages, else the desktop. */
export function back(go: (path: string) => void, h: Pick<History, "state" | "back"> = history): void {
  if (cameFrom(h.state) !== undefined) h.back();
  else go("/");
}

/** An address as the page has it: location, or a URL. */
export interface Address {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export type Lead =
  | { readonly kind: "here" }
  | { readonly kind: "to"; readonly address: string }
  | { readonly kind: "app"; readonly name: string; readonly title: string; readonly id?: string }
  | { readonly kind: "gone" }
  | { readonly kind: "none" };

/** The apps V0.2 had at a path of their own (/events/…), by that name, with what people call them; pol's are in market/. */
export const V02_APPS: ReadonlyMap<string, string> = new Map([
  ["archive", "档案馆"],
  ["bulletin", "布告栏"],
  ["clock", "水钟"],
  ["curate", "策展"],
  ["echo", "回声"],
  ["embassy", "大使馆"],
  ["events", "活动"],
  ["garden", "花园"],
  ["health", "健康"],
  ["health-desk", "健康服务台"],
  ["live", "现场"],
  ["local", "在地传输"],
  ["plaza", "广场"],
  ["sola", "Social Layer"],
]);

/** The apps pol ships at a path of their own (/<name>/…): V0.2's plus pol's own additions in market/. */
export const SHIPPED_APPS: ReadonlyMap<string, string> = new Map([
  ...V02_APPS,
  ["card", "名片"],
  ["board", "City Board"],
  ["demos", "助手"],
  ["feed", "Feed"],
  ["health", "PhysiMind"],
  ["poap", "纪念章"],
  ["podcast", "播客"],
  ["podcast-r2", "播客 R2 托管"],
  ["post", "发布"],
  ["role", "身份组"],
  ["spaces", "空间"],
  ["who", "Who"],
  ["zutalk", "ZuTalk"],
]);

/** An uninstalled app listing in the shown city's workshop that uniquely holds `/<name>`. */
export interface KnownListing {
  readonly id: string;
  readonly name: string;
  readonly title: string;
}
/**
 * The apps that come with pol and every city installs by default until it says otherwise (market/<name>/package.json
 * `pol.default`, which the workshop reads from the catalogue; ui-notes missing.test.ts holds the two to each other).
 */
export const V02_DEFAULTS: ReadonlySet<string> = new Set([
  "archive",
  "board",
  "card",
  "curate",
  "demos",
  "echo",
  "embassy",
  "events",
  "feed",
  "garden",
  "live",
  "plaza",
  "role",
  "spaces",
  "who",
]);

/** V0.2's pages whose content pol cannot read. */
export const V02_GONE: ReadonlySet<string> = new Set(["proof", "square", "saved.html"]);

/** An installed app, as its address needs it (packages/device apps.ts Installed). */
export interface AppAt {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly byDefault: boolean;
}

const POL = "pol";

/**
 * Of two or more apps on this device that share a short name (published by different people): the one
 * whose pages are at /<short name>/…; the others' are at /app/<ID>/…. The one that came with pol, else
 * the one the city installs by default; when that is not one app, none of them, and all are at
 * /app/<ID>/… (zumind 0151).
 */
export function holderOf<A extends AppAt>(same: readonly A[]): A | undefined {
  const one = (of: readonly A[]): A | undefined => (of.length === 1 ? of[0] : undefined);
  return one(same.filter((a) => a.publisher === POL)) ?? one(same.filter((a) => a.byDefault));
}

/** Whether a short name is someone else's: the page's own, V0.2's, the hosts' (RESERVED_NAMES). */
export type Reserved = (name: string) => boolean;
const reservedNames: Reserved = (name) => RESERVED_NAMES.has(name);

/**
 * Where an installed app's pages are: /<short name>, or /app/<ID> when the name is reserved or another app holds it.
 * `reserved` is RESERVED_NAMES unless given; the layout adds the first parts of the pages registered with it.
 */
export function appBase(app: AppAt, apps: readonly AppAt[], reserved: Reserved = reservedNames): string {
  const byId = `/app/${app.id}`;
  if (reserved(app.name)) return byId;
  const same = apps.filter((a) => a.name === app.name);
  if (same.length < 2) return `/${app.name}`;
  return holderOf(same)?.id === app.id ? `/${app.name}` : byId;
}

/**
 * The installed app whose page `path` is, by its short name (/health/add) or by its ID (/app/<ID>/add),
 * with the rest of the path after it ("/add", or ""). A name answers only for the app that holds it (appBase).
 */
export function appAt<A extends AppAt>(
  path: string,
  apps: readonly A[],
  reserved: Reserved = reservedNames,
): { readonly app: A; readonly rest: string } | undefined {
  const [first = "", second = ""] = path.slice(1).split("/");
  if (first === "app") {
    const app = apps.find((a) => a.id === second);
    return app && { app, rest: path.slice(`/app/${second}`.length) };
  }
  const app = apps.find((a) => a.name === first && appBase(a, apps, reserved) === `/${first}`);
  return app && { app, rest: path.slice(1 + first.length) };
}

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/**
 * Where `at` leads. `drawn` says whether the shell has a page at a path;
 * `moved` is where a V0.2 address leads on this device (the layout's
 * oldPath: an installed app of that name, or one of the shell's own pages),
 * undefined when nothing here answers to it; `apps` are the apps on this
 * device, undefined when it has no apps service and so nothing to install from;
 * `reserved` as for appBase.
 */
export function leadOf(
  at: Address,
  drawn: (path: string) => boolean,
  moved: (path: string) => string | undefined,
  apps: readonly AppAt[] | undefined,
  reserved: Reserved = reservedNames,
  listed?: ReadonlyMap<string, KnownListing>,
): Lead {
  const kept = at.search + at.hash;
  let path = at.pathname;
  if (/^\/polis(\/|$)/.test(path)) path = `/embassy${path.slice("/polis".length)}`;
  if (/^\/agora(\/|$)/.test(path)) path = `/kiln${path.slice("/agora".length)}`;
  if (/^\/garden\/city\/?$/.test(path)) return { kind: "gone" };
  const lead = (to: string): Lead => (to === at.pathname ? { kind: "here" } : { kind: "to", address: to + kept });

  const passport = /^\/(?:passport\/)?(join|visit)\/([^/]+)\/?$/.exec(path);
  if (passport) {
    const [, what = "", city = ""] = passport;
    const target = decoded(city);
    const validCity = target.startsWith("did:") || (target.includes(".") && isHandle(target));
    if (!validCity) return { kind: "gone" };
    const normalized = target.startsWith("did:") ? city : normalizeHandle(target);
    return lead(`/passport/${what}/${normalized}`);
  }
  if (/^\/link\/?$/.test(path) && !new URLSearchParams(at.search).has("room")) return lead("/give");

  if (apps !== undefined) {
    const id = /^\/app\/([a-z2-7]{26})(?:\/|$)/.exec(path)?.[1];
    if (id !== undefined && !apps.some((a) => a.id === id)) {
      if (isCityBoard(id)) return { kind: "app", name: "", title: "", id };
      const shipped = [...SHIPPED_APPS].find(([name]) => appId(POL, name) === id);
      return { kind: "app", name: shipped?.[0] ?? "", title: shipped?.[1] ?? "", id };
    }
    const shown = appAt(path, apps, reserved);
    if (shown !== undefined) return lead(appBase(shown.app, apps, reserved) + shown.rest);
  }

  if (drawn(path)) return lead(path);
  const to = moved(path);
  if (to !== undefined) return lead(to);
  const [first = ""] = path.slice(1).split("/");
  if (first === "board") return { kind: "app", name: "", title: "", id: appId(POL, first) };
  const title = SHIPPED_APPS.get(first);
  if (title !== undefined) return { kind: "app", name: first, title };
  if (V02_GONE.has(first)) return { kind: "gone" };
  if (listed !== undefined && SHORT_NAME.test(first) && !reserved(first) && !apps?.some((a) => a.name === first)) {
    const hit = listed.get(first);
    if (hit !== undefined) return { kind: "app", name: hit.name, title: hit.title, id: hit.id };
  }
  return { kind: "none" };
}

/** What the passport is given at /passport/<path>: where it is, and the invitation or the city the address names. */
export interface PassportAt {
  readonly path: string;
  /** /passport/join/<city>#<code>: the city's DID and the invitation code, `<cid>.<hex>` as the embassy writes it. */
  readonly invite?: { readonly city: string; readonly code: string };
  /** /passport/visit/<city>: the city's DID. */
  readonly visit?: string;
}

export function passportAt(at: Pick<Address, "pathname" | "hash">): PassportAt {
  const path = at.pathname.replace(/^\/passport\/?/, "").replace(/\/$/, "");
  const [what = "", rawCity = ""] = path.split("/");
  const city = decoded(rawCity);
  const normalizedCity = city !== "" && !city.startsWith("did:") && city.includes(".") && isHandle(city) ? normalizeHandle(city) : city;
  if (what === "join" && normalizedCity !== "") {
    return { path, invite: { city: normalizedCity, code: decoded(at.hash.replace(/^#/, "")) } };
  }
  if (what === "visit" && normalizedCity !== "") return { path, visit: normalizedCity };
  return { path };
}

const HEX_ID = /^[0-9a-f]{24,}$/i;
const ASCII_WORDS = /[a-z0-9]+/g;
const DEFAULT_SLUG_MAX = 36;
const DEFAULT_HEX_CODE_LEN = 10;

const MAX_RAW_CODE_LEN = 16;
const V02_HEX_KEY = /^v02-([0-9a-f]{32,64})$/i;

function hashKey36(text: string): string {
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `k${h.toString(36)}`;
}

function cleanCodePart(raw: string): string {
  if (raw.length <= MAX_RAW_CODE_LEN && /^[a-z0-9_-]+$/i.test(raw)) {
    const trimmed = raw.toLowerCase().replace(/^-+|-+$/g, "");
    if (trimmed !== "") return trimmed;
  }
  return hashKey36(raw);
}

const alnumTail = (did: string): string => (did.split(":").pop() ?? did).toLowerCase().replace(/[^a-z0-9]/g, "");

const fullAuthorToken = (did: string): string =>
  did
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

interface CodeCandidate {
  readonly id: string;
  readonly by: string;
  readonly rawKey: string;
  readonly isHex: boolean;
  readonly baseKey: string;
  readonly fullKey: string;
  readonly authorTail: string;
  readonly authorFull: string;
  hexLen: number;
  didLen: number;
  useFullAuthor: boolean;
  useFullKey: boolean;
}

function makeCandidate(id: string): CodeCandidate {
  const tilde = id.indexOf("~");
  const by = tilde > 0 ? id.slice(0, tilde) : "";
  const rawKey = tilde > 0 ? id.slice(tilde + 1) : id;
  const v02Hex = V02_HEX_KEY.exec(rawKey)?.[1];
  const hexKey = v02Hex ? v02Hex.toLowerCase() : HEX_ID.test(rawKey) ? rawKey.toLowerCase() : "";
  const isHex = hexKey !== "";
  return {
    id,
    by,
    rawKey: isHex ? hexKey : rawKey,
    isHex,
    baseKey: isHex ? hexKey.slice(0, DEFAULT_HEX_CODE_LEN) : cleanCodePart(rawKey),
    fullKey: fullAuthorToken(rawKey),
    authorTail: alnumTail(by),
    authorFull: fullAuthorToken(by),
    hexLen: isHex ? Math.min(DEFAULT_HEX_CODE_LEN, hexKey.length) : 0,
    didLen: 0,
    useFullAuthor: false,
    useFullKey: false,
  };
}

function renderCandidate(c: CodeCandidate): string {
  const basePart = c.isHex ? c.rawKey.slice(0, Math.min(c.hexLen, c.rawKey.length)) : c.baseKey;
  const keyPart = c.useFullKey && c.fullKey !== "" ? `${basePart}-${c.fullKey}` : basePart;
  if (c.useFullAuthor && c.authorFull !== "") return `${keyPart}-${c.authorFull}`;
  if (c.didLen > 0 && c.authorTail !== "") return `${keyPart}-${c.authorTail.slice(-Math.min(c.didLen, c.authorTail.length))}`;
  return keyPart;
}

function advanceCandidate(c: CodeCandidate): boolean {
  if (c.isHex && c.hexLen < c.rawKey.length) {
    c.hexLen = Math.min(c.rawKey.length, c.hexLen + 2);
    return true;
  }
  if (c.authorTail.length > c.didLen) {
    c.didLen = c.didLen === 0 ? Math.min(6, c.authorTail.length) : Math.min(c.authorTail.length, c.didLen + 2);
    return true;
  }
  if (!c.useFullAuthor && c.authorFull !== "") {
    c.useFullAuthor = true;
    return true;
  }
  if (!c.useFullKey && c.fullKey !== "") {
    c.useFullKey = true;
    return true;
  }
  return false;
}

/**
 * Extracts lowercase ASCII words from `title` separated by hyphens, capped at `maxLength` characters.
 * Pure CJK or symbol-only titles return `""` so callers fall back directly to the short code.
 */
export function titleSlug(title: string, maxLength = DEFAULT_SLUG_MAX): string {
  const words = title.toLowerCase().match(ASCII_WORDS);
  if (!words || words.length === 0) return "";
  let out = "";
  for (const word of words) {
    if (out === "") {
      out = word.slice(0, maxLength);
      if (word.length >= maxLength) break;
      continue;
    }
    if (out.length + 1 + word.length > maxLength) break;
    out = `${out}-${word}`;
  }
  return out;
}

/**
 * Computes a suffix-free map from record `id` to short URL code across `ids` in linear time per disambiguation round.
 */
export function recordCodeMap(ids: Iterable<string>): ReadonlyMap<string, string> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  if (unique.length === 1) {
    const only = unique[0] ?? "";
    return new Map([[only, renderCandidate(makeCandidate(only))]]);
  }
  const list = unique.map(makeCandidate);
  for (let round = 0; round < 40; round++) {
    const codes = list.map(renderCandidate);
    const holders = new Map<string, number[]>();
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === undefined) continue;
      const bucket = holders.get(code);
      if (bucket) bucket.push(i);
      else holders.set(code, [i]);
    }
    const colliding = new Set<number>();
    for (const indices of holders.values()) {
      if (indices.length > 1) for (const idx of indices) colliding.add(idx);
    }
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === undefined) continue;
      let dash = code.indexOf("-");
      while (dash >= 0) {
        const suffix = code.slice(dash + 1);
        const other = holders.get(suffix);
        if (other) {
          colliding.add(i);
          for (const idx of other) colliding.add(idx);
        }
        dash = code.indexOf("-", dash + 1);
      }
    }
    if (colliding.size === 0) {
      const out = new Map<string, string>();
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const code = codes[i];
        if (item !== undefined && code !== undefined) out.set(item.id, code);
      }
      return out;
    }
    let progressed = false;
    for (const idx of colliding) {
      const target = list[idx];
      if (target && advanceCandidate(target)) progressed = true;
    }
    if (!progressed) break;
  }
  const out = new Map<string, string>();
  for (const item of list) out.set(item.id, renderCandidate(item));
  return out;
}

const isReadonlyMap = (peers: ReadonlyMap<string, string> | Iterable<string>): peers is ReadonlyMap<string, string> => peers instanceof Map;

/**
 * Deterministic short code for `id`, disambiguated against `peers` when given.
 */
export function shortCodeOfId(id: string, peers?: ReadonlyMap<string, string> | Iterable<string>): string {
  if (!peers) return renderCandidate(makeCandidate(id));
  if (isReadonlyMap(peers)) {
    const hit = peers.get(id);
    if (hit !== undefined) return hit;
    return recordCodeMap([...peers.keys(), id]).get(id) ?? renderCandidate(makeCandidate(id));
  }
  return recordCodeMap([...peers, id]).get(id) ?? renderCandidate(makeCandidate(id));
}

/**
 * Formats a human-readable Notion/Luma-style `[title-slug-]shortCode` URL segment for `id`.
 */
export function recordSlug(id: string, title: string, peers?: ReadonlyMap<string, string> | Iterable<string>): string {
  const code = shortCodeOfId(id, peers);
  const slug = titleSlug(title);
  return slug === "" ? code : `${slug}-${code}`;
}

/**
 * Resolves a URL segment (`[title-slug-]shortCode` or legacy composite `did:...~key` / 64-hex ID) to its matching item.
 */
export function resolveRecordSlug<T>(
  param: string,
  items: Iterable<T>,
  idOf: (item: T) => string,
  titleOf?: (item: T) => string,
  codes?: ReadonlyMap<string, string>,
): T | undefined {
  const raw = decoded(param).trim();
  if (raw === "") return undefined;
  const list = Array.isArray(items) ? (items as readonly T[]) : [...items];
  if (list.length === 0) return undefined;
  for (const item of list) {
    if (idOf(item) === raw) return item;
  }
  const map = codes ?? recordCodeMap(list.map(idOf));
  const lower = raw.toLowerCase();
  if (titleOf) {
    for (const item of list) {
      if (recordSlug(idOf(item), titleOf(item), map) === lower) return item;
    }
  }
  let bestItem: T | undefined;
  let bestLen = -1;
  for (const item of list) {
    const code = map.get(idOf(item)) ?? shortCodeOfId(idOf(item), map);
    if ((lower === code || lower.endsWith(`-${code}`)) && code.length > bestLen) {
      bestItem = item;
      bestLen = code.length;
    }
  }
  if (bestItem !== undefined) return bestItem;
  for (const item of list) {
    const base = shortCodeOfId(idOf(item));
    if ((lower === base || lower.endsWith(`-${base}`)) && base.length > bestLen) {
      bestItem = item;
      bestLen = base.length;
    }
  }
  if (bestItem !== undefined) return bestItem;
  const tailToken = lower.slice(lower.lastIndexOf("-") + 1);
  if (/^[0-9a-f]{8,64}$/.test(tailToken)) {
    for (const item of list) {
      const rawId = idOf(item);
      const tilde = rawId.indexOf("~");
      const rawPart = tilde > 0 ? rawId.slice(tilde + 1) : rawId;
      const v02Hex = V02_HEX_KEY.exec(rawPart)?.[1];
      const key = (v02Hex ?? rawPart).toLowerCase();
      if (HEX_ID.test(key) && key.startsWith(tailToken)) return item;
    }
  }
  return undefined;
}
