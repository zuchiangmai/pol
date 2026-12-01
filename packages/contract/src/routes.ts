import { appId, RESERVED_NAMES, SHORT_NAME } from "./market.ts";

/** The page that draws an address nothing answers to. */
export const MISSING_PAGE = "shell.missing";
/** The page that draws an installed app's data tree when it has no React page of its own. */
export const APP_PAGE = "shell.app";
/** The page that opens an uninstalled app on demand when a deep link names it. */
export const OPENING_PAGE = "workshop.opening";

const SERVED = ["/.well-known/", "/directory/"] as const;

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
 * The title of the city's home page: its name, then its tagline when it has one (zumind 0180), written as the tab's
 * other titles are ("name · tagline"). The host writes it into the head (@pol/city-head) and the layout into the tab.
 */
export function homeTitle(name: string, tagline: string | undefined): string {
  const line = tagline?.trim() ?? "";
  return line === "" ? name : `${name} · ${line}`;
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
  ["health", "PhysiMind"],
  ["poap", "纪念章"],
  ["podcast", "播客"],
  ["podcast-r2", "播客 R2 托管"],
  ["post", "发布"],
  ["spaces", "空间"],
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
  "curate",
  "echo",
  "embassy",
  "events",
  "garden",
  "live",
  "plaza",
  "spaces",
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
    if (!decoded(city).startsWith("did:")) return { kind: "gone" };
    return lead(`/passport/${what}/${city}`);
  }
  if (/^\/link\/?$/.test(path) && !new URLSearchParams(at.search).has("room")) return lead("/give");

  if (apps !== undefined) {
    const id = /^\/app\/([a-z2-7]{26})(?:\/|$)/.exec(path)?.[1];
    if (id !== undefined && !apps.some((a) => a.id === id)) {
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
  const [what = "", city = ""] = path.split("/");
  if (what === "join" && city !== "") return { path, invite: { city: decoded(city), code: decoded(at.hash.replace(/^#/, "")) } };
  if (what === "visit" && city !== "") return { path, visit: decoded(city) };
  return { path };
}
