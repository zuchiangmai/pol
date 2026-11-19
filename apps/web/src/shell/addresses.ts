// Where an address leads. pol answers at the same address as V0.2, so the
// links people kept and shared from V0.2 (sibian-os src/system/route.js) must
// lead somewhere: an invitation to the passport's join flow, a city's address
// to its page in the passport, an app's address to the installed app of that
// name, V0.2's renamed pages to their new names. What follows the # stays as
// it was: an invitation's key is there, and it is never sent to the host. What
// nothing answers is said to be so (pages.ts), never drawn as the desktop.
// Nothing here touches the DOM.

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

/** What a person calls one of V0.2's apps (V02_APPS) in their language: the name in the app's own manifest, as V0.2 translated it. */
export const appTitle = (name: string): string => {
  const title = V02_APPS.get(name);
  return title === undefined ? name : domain(name)(title, { $ctx: "manifest.name" });
};

/** V0.2's pages whose content pol cannot read. */

const V02_GONE: ReadonlySet<string> = new Set(["proof", "square", "saved.html"]);

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/**
 * Where `at` leads. `drawn` says whether the shell has a page at a path;
 * `moved` is where a V0.2 address leads on this device (the React layer's
 * oldPath: an installed app of that name, or one of the shell's own pages),
 * undefined when nothing here answers to it; `installed` says whether an app
 * of that ID is on this device.
 */
export function leadOf(
  at: Address,
  drawn: (path: string) => boolean,
  moved: (path: string) => string | undefined,
  installed: (id: string) => boolean,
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
  // A computer's login code (/link#s.…) was taken by the device that holds the identity: in pol that is 交给另一台设备.
  // pol's own /link?room=… is where the host sends a phone's camera that opened a new device's code (host relay.ts).
  if (/^\/link\/?$/.test(path) && !new URLSearchParams(at.search).has("room")) return lead("/give");

  // An app's own address on a device that does not have it is its page in the workshop, where it is installed. The
  // rest of the address is the app's own and means nothing to the workshop, which takes /workshop/app/<id> exactly.
  const app = /^\/app\/([a-z2-7]{26})(?:\/|$)/.exec(path)?.[1];
  if (app !== undefined && !installed(app)) return { kind: "to", address: `/workshop/app/${app}` };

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
