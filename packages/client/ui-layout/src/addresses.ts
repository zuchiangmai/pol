// Where an address leads. pol answers at the same address as V0.2, so the
// links people kept and shared from V0.2 (sibian-os src/system/route.js) must
// lead somewhere: an invitation to the passport's join flow, a city's address
// to its page in the passport, an app's address to the installed app of that
// name, V0.2's renamed pages to their new names. What follows the # stays as
// it was: an invitation's key is there, and it is never sent to the host. What
// nothing answers is said to be so (packages/client/ui-notes missing.ts), never drawn as the desktop.
// Nothing here touches the DOM.

import { RESERVED_NAMES } from "@pol/device";
import { domain } from "@pol/ui/words";

/** An address as the page has it: location, or a URL. */
export interface Address {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export type Lead =
  /** The address is pol's own: the page at it is drawn as it is. */
  | { readonly kind: "here" }
  /** The same thing is at another address (`address` keeps the search and the hash): the address is replaced, then drawn. */
  | { readonly kind: "to"; readonly address: string }
  /** One of V0.2's apps, not on this device yet: it may still come (a default install), or be installed from the workshop. */
  | { readonly kind: "app"; readonly name: string; readonly title: string }
  /** It carried something only V0.2 could read: an old invitation, a proof, the garden square. */
  | { readonly kind: "gone" }
  /** Nothing answers to it. */
  | { readonly kind: "none" };

/** The apps V0.2 had at a path of their own (/events/…), by that name, with what people call them; pol's are in market/. */
export const V02_APPS: ReadonlyMap<string, string> = new Map([
  ["aide", "助手"],
  ["archive", "档案馆"],
  ["bulletin", "布告栏"],
  ["clock", "水钟"],
  ["curate", "策展"],
  ["echo", "回声"],
  ["embassy", "大使馆"],
  ["events", "活动"],
  ["friends", "友人"],
  ["garden", "园地"],
  ["hack", "黑客松"],
  ["health", "健康"],
  ["health-desk", "健康服务台"],
  ["live", "现场"],
  ["local", "在地传输"],
  ["plaza", "广场"],
  ["podcast", "播客"],
  ["sleep", "睡眠"],
  ["sola", "Social Layer"],
  ["tape", "录制"],
]);

/**
 * V0.2's apps that every city installs by default until it says otherwise (market/<name>/package.json `pol.default`,
 * which the workshop reads from the catalogue; apps/web/test/shell-addresses.test.ts holds the two to each other).
 */
export const V02_DEFAULTS: ReadonlySet<string> = new Set(["archive", "curate", "embassy", "events", "garden", "live", "plaza"]);

/** What a person calls one of V0.2's apps (V02_APPS) in their language: the name in the app's own manifest, as V0.2 translated it. */
export const appTitle = (name: string): string => {
  const title = V02_APPS.get(name);
  return title === undefined ? name : domain(name)(title, { $ctx: "manifest.name" });
};

/** V0.2's pages whose content pol cannot read. */
export const V02_GONE: ReadonlySet<string> = new Set(["proof", "square", "saved.html"]);

/** An installed app, as its address needs it (packages/device apps.ts Installed). */
export interface AppAt {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly byDefault: boolean;
}

/** The publisher of the apps that come with pol (packages/app-workshop POL). */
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
): Lead {
  const kept = at.search + at.hash;
  let path = at.pathname;
  // Pages V0.2 renamed itself: 大使馆 was polis, 工坊 was agora; a garden's /garden/city became the square.
  if (/^\/polis(\/|$)/.test(path)) path = `/embassy${path.slice("/polis".length)}`;
  if (/^\/agora(\/|$)/.test(path)) path = `/kiln${path.slice("/agora".length)}`;
  if (/^\/garden\/city\/?$/.test(path)) return { kind: "gone" };
  const lead = (to: string): Lead => (to === at.pathname ? { kind: "here" } : { kind: "to", address: to + kept });

  // An invitation (/join/<city>#<key>) and a city's address (/visit/<city>) are pages of the passport. pol's cities
  // are named by a DID; V0.2's were not, and pol cannot read what such a link carries.
  const passport = /^\/(?:passport\/)?(join|visit)\/([^/]+)\/?$/.exec(path);
  if (passport) {
    const [, what = "", city = ""] = passport;
    if (!decoded(city).startsWith("did:")) return { kind: "gone" };
    return lead(`/passport/${what}/${city}`);
  }
  // A computer's login code (/link#s.…) was taken by the device that holds the identity: in pol that is 连接新设备 at /give.
  // pol's own /link?room=… is where the host sends a phone's camera that opened a new device's code (host relay.ts).
  if (/^\/link\/?$/.test(path) && !new URLSearchParams(at.search).has("room")) return lead("/give");

  if (apps !== undefined) {
    // An app's own address on a device that does not have it is its page in the workshop, where it is installed. The
    // rest of the address is the app's own and means nothing to the workshop, which takes /workshop/app/<id> exactly.
    const id = /^\/app\/([a-z2-7]{26})(?:\/|$)/.exec(path)?.[1];
    if (id !== undefined && !apps.some((a) => a.id === id)) return { kind: "to", address: `/workshop/app/${id}` };
    // An installed app's page is at its short name, or at its ID when the name is not its (appBase); at the other of the two, it is the same page.
    const shown = appAt(path, apps, reserved);
    if (shown !== undefined) return lead(appBase(shown.app, apps, reserved) + shown.rest);
  }

  if (drawn(path)) return lead(path);
  const to = moved(path);
  if (to !== undefined) return lead(to);
  const [first = ""] = path.slice(1).split("/");
  const title = V02_APPS.get(first);
  if (title !== undefined) return { kind: "app", name: first, title };
  if (V02_GONE.has(first)) return { kind: "gone" };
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
