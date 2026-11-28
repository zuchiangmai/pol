// The workshop's records (zumind 0123–0127, 0133, 0135; the record types are
// pol's own, 0110). A resident publishes an app with an app/listing record
// written to the city, at the path of the app's short name; publishing again
// at that path is a new version, and devices follow it (0108). Its publisher
// withdraws it with app/withdrawal at the same path, `ok: false` to put it
// back; devices that have it keep it and stop following it. A coordinator in
// office, or the city, takes an app down with app/takedown and sets a default
// install with app/default, each at the path of the app's ID, `ok: false` to
// undo. Only listings by residents show (0124); there is no review and no
// featured list (0123).

import { evaluateBundle } from "@pol/boot/sandbox";
import { base32Encode, Cid, type CityState, hasRole, RAW, sha256, utf8, type ValueMap } from "@pol/zu";
import type { HeldRecord } from "./records.ts";
import * as sourceContract from "./source.ts";
import { v } from "./view.ts";

const SHARED_SOURCE: typeof sourceContract = {
  batch: sourceContract.batch,
  cell: sourceContract.cell,
  derive: sourceContract.derive,
  isModel: sourceContract.isModel,
  isSource: sourceContract.isSource,
};

/** Pure contract modules injected by the host into every workshop SES compartment (`evaluateBundle` `shared`). */
export const MARKET_SHARED: Readonly<Record<string, unknown>> = {
  "@pol/contract/source": SHARED_SOURCE,
  "@pol/view": { v },
};

export const LISTING_TYPE = "app/listing";
export const WITHDRAWAL_TYPE = "app/withdrawal";
export const TAKEDOWN_TYPE = "app/takedown";
export const DEFAULT_TYPE = "app/default";
export const DESK_TYPE = "app/desk";

/** An app's short name: its path, and half of its ID; it does not change once published (0135). */
export const SHORT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Short names no app is published under: an installed app's pages are at /<short name>/… (apps/web
 * shell/addresses.ts), so these are the first parts of the addresses that are someone else's. An app
 * published under one before it was here is at /app/<ID>/… instead. apps/web's tests hold the page's
 * own routes to this list.
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  // The page's own (apps/web main.ts).
  ...["app", "me", "notes", "new", "receive", "give", "recover", "upgrade", "link", "login", "settings", "workshop", "passport", "push"],
  // V0.2's that lead somewhere else (apps/web shell/addresses.ts, packages/ui SHELL_PAGES).
  ...["join", "visit", "kiln", "agora", "polis", "hall", "identity", "log", "proof", "square"],
  // What the hosts answer outside the page (deploy/*/nginx.conf, deploy/zuchiangmai.com/locations.inc).
  ...["assets", "market", "directory", "near", "relay", "ping", "hub", "drop", "geo", "ns", "l10n", "ai", "stt", "watcher"],
  ...["files", "sites", "u", "p", "pod", "did"],
]);

/** A plugin's ID: the hash of its publisher's DID and its short name (zumind 0107), base32, 26 characters. */
export function appId(publisher: string, name: string): string {
  return base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);
}

export interface Listing {
  readonly id: string;
  /** The listing record's CID: one version of the app. */
  readonly cid: string;
  readonly publisher: string;
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  /** What changed in this version; empty when the publisher said nothing. */
  readonly notes: string;
  /** The bundle: script text that evaluates to (require) => exports. */
  readonly code: string;
  /** What the app asks for, by service: its row's intercept once the person agrees. */
  readonly grants: Readonly<Record<string, unknown>>;
  /** The city services it uses, such as "llm" (0120). */
  readonly services: readonly string[];
  /** One of the workshop's categories: 活动, 记录, AI, 空间, 工具. */
  readonly category: string;
  /** One of the page's app icons (a-*) with one of its colors, or one of its pictures (p-*), which has its own. */
  readonly icon: string;
  readonly color: string;
  /** Whom it is for (AUDIENCES): its tile and its card in the workshop show only to them. Empty: everyone. */
  readonly for: readonly Audience[];
  /** False for an app with no tile: it is opened from another app's page, or fills a place in one (V0.2's `desktop: false`). */
  readonly desk: boolean;
  readonly at: number;
  /** Bundle URL when `code` is omitted in a precompiled catalogue. */
  readonly codeUrl?: string;
  /** Precompiled declared types from the bundle when `code` is omitted. */
  readonly types?: readonly {
    readonly type: string;
    readonly word: string;
    readonly reach: string;
    readonly growth: string;
    readonly sign?: string;
    readonly key?: string;
  }[];
  /** Non-`main` slot owners filled by this app's client interface plugin. */
  readonly fills?: readonly string[];
  /** Whether this app's model exposes a desktop `tile` signal. */
  readonly hasTile?: boolean;
}

/**
 * The kinds of person a city has (specs/city.md; @pol/zu city.ts), as a listing names whom an app is for (V0.2's
 * manifest `for` and `inviters`). Hiding a tile or a card refuses nothing: what an app writes is judged where it is
 * written, by the city's rules.
 */
export const AUDIENCES = ["resident", "coordinator", "curator", "inviter"] as const;
export type Audience = (typeof AUDIENCES)[number];

/** The kinds a listing or a package.json names, in AUDIENCES's order and once each; anything else is dropped. */
export const audienceOf = (value: unknown): Audience[] => (Array.isArray(value) ? AUDIENCES.filter((kind) => value.includes(kind)) : []);

/** What the person is in the city on this device: living there or not, and the offices held. */
export interface Standing {
  readonly resident: boolean;
  readonly roles: ReadonlySet<string>;
}

/**
 * Whether an app for `audience` is for this person: its tile is drawn, its card offered. `here` is undefined
 * before the city has been read, and when nobody is signed in on this device. Any one kind the person is will do.
 * An office counts by itself, as V0.2 asked only for the office; an inviter counts while living in the city, as
 * V0.2 drew 大使馆 for an inviter who was a member.
 */
export function forPerson(audience: readonly Audience[], here: Standing | undefined): boolean {
  if (audience.length === 0) return true;
  if (here === undefined) return false;
  return audience.some((kind) => {
    if (kind === "resident") return here.resident;
    if (kind === "inviter") return here.resident && here.roles.has(kind);
    return here.roles.has(kind);
  });
}

export const CATEGORIES = ["活动", "记录", "AI", "空间", "工具"] as const;
export const COLORS = ["blue", "ink", "green", "violet", "clay", "teal", "rose"] as const;
export const APP_ICONS = ["a-wave", "a-branch", "a-book", "a-caption", "a-sheet", "a-pin", "a-quote", "a-vote", "a-cal"] as const;
/** The page's pictures an app can take for its tile: V0.2's, each with the ground and ink it had there. */
export const APP_ART = [
  "p-heroes",
  "p-logographos",
  "p-seal",
  "p-passport",
  "p-acropolis",
  "p-pinakotheke",
  "p-layers",
  "p-symbolon",
  "p-shelves",
  "p-stoa",
  "p-stele",
  "p-theatre",
  "p-echo",
  "p-garden",
  "p-bema",
  "p-tablet",
  "p-salpinx",
  "p-lampas",
  "p-clepsydra",
  "p-asklepios",
  "p-health",
  "p-deskstaff",
  "p-kline",
  "p-orchestra",
  "p-tholos",
] as const;
/** Whether an icon's name is a picture's: it is drawn on its own ground, and the listing's color is not used. */
export const isPicture = (icon: string): boolean => icon.startsWith("p-");

/** The body a listing is written with. */
export function listingBody(
  input: Omit<Listing, "id" | "cid" | "publisher" | "at" | "services" | "category" | "icon" | "color" | "notes" | "for" | "desk"> &
    Partial<Pick<Listing, "services" | "category" | "icon" | "color" | "notes" | "for" | "desk">>,
): ValueMap {
  // `for` and `desk` are written only when they say something, so a listing that says neither is what it was before them.
  const audience = audienceOf(input.for);
  return {
    ...(input.notes ? { notes: input.notes } : {}),
    ...(audience.length > 0 ? { for: audience } : {}),
    ...(input.desk === false ? { desk: false } : {}),
    name: input.name,
    title: input.title,
    summary: input.summary,
    version: input.version,
    code: input.code,
    grants: { ...input.grants } as ValueMap,
    services: [...(input.services ?? [])],
    category: input.category ?? "工具",
    icon: input.icon ?? "a-sheet",
    color: input.color ?? "blue",
  };
}

export function parseListing(held: HeldRecord): Listing | undefined {
  const { header, body } = held;
  if (header.type !== LISTING_TYPE || !body) return undefined;
  const { name, title, summary, version, code, grants } = body;
  if (typeof name !== "string" || !SHORT_NAME.test(name) || name !== header.key) return undefined;
  if (typeof title !== "string" || typeof summary !== "string" || typeof version !== "string" || typeof code !== "string") return undefined;
  if (grants === null || typeof grants !== "object" || Array.isArray(grants)) return undefined;
  const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(value as T) ? (value as T) : fallback;
  const services = Array.isArray(body.services) ? body.services.filter((x): x is string => typeof x === "string") : [];
  return {
    id: appId(header.by, name),
    cid: held.cid.toString(),
    publisher: header.by,
    name,
    title,
    summary,
    version,
    notes: typeof body.notes === "string" ? body.notes : "",
    code,
    grants: grants as Record<string, unknown>,
    services,
    category: pick(body.category, CATEGORIES, "工具"),
    icon: pick(body.icon, [...APP_ICONS, ...APP_ART], "a-sheet"),
    color: pick(body.color, COLORS, "blue"),
    for: audienceOf(body.for),
    desk: body.desk !== false,
    at: Number(header.at),
  };
}

export interface Market {
  /** What the city's workshop shows: listed by residents, not taken down, not withdrawn. */
  readonly listings: readonly Listing[];
  readonly defaults: ReadonlySet<string>;
  /**
   * Apps the city said are not default installs (the newest app/default says `ok: false`): an app that comes with pol
   * as a default is then not one in this city.
   */
  readonly notDefault: ReadonlySet<string>;
  /** Apps the city explicitly chose to show on the home screen (newest app/desk says `ok: true`). */
  readonly deskShown: ReadonlySet<string>;
  /** Apps the city explicitly chose to hide from the home screen (newest app/desk says `ok: false`). */
  readonly deskHidden: ReadonlySet<string>;
  readonly takenDown: ReadonlySet<string>;
  /** Apps their publishers withdrew. */
  readonly withdrawn: ReadonlySet<string>;
  /** The apps taken down, as listed: what a coordinator may put back (大使馆's 本城的应用). */
  readonly down: readonly Listing[];
}

/** Folds a city's app/* records, as they stand now, with its state. */
export function marketOf(city: string, records: readonly HeldRecord[], state: CityState): Market {
  const may = (by: string): boolean => by === city || hasRole(state, by, "coordinator");
  // Each signer keeps one record per app (its path), so the city and each coordinator may each have said something:
  // the newest word about an app decides, whoever in office said it. (Taking an app down is undone by a later
  // `ok: false` from anyone who may; a default the city set at the upgrade is undone by a coordinator.)
  const said = (type: string): Map<string, boolean> => {
    const newest = new Map<string, { ok: boolean; at: number; cid: string }>();
    for (const { cid, header, body } of records) {
      if (header.type !== type || header.to !== city || !body || !may(header.by)) continue;
      if (typeof body.app !== "string" || typeof body.ok !== "boolean" || body.app !== header.key) continue;
      const at = Number(header.at);
      const id = cid.toString();
      const was = newest.get(body.app);
      if (!was || at > was.at || (at === was.at && id > was.cid)) newest.set(body.app, { ok: body.ok, at, cid: id });
    }
    return new Map([...newest].map(([app, x]) => [app, x.ok]));
  };
  const where = (words: Map<string, boolean>, ok: boolean): Set<string> =>
    new Set([...words].filter(([, x]) => x === ok).map(([app]) => app));
  const takenDown = where(said(TAKEDOWN_TYPE), true);
  const defaultWords = said(DEFAULT_TYPE);
  const defaults = where(defaultWords, true);
  const notDefault = where(defaultWords, false);
  const deskWords = said(DESK_TYPE);
  const deskShown = where(deskWords, true);
  const deskHidden = where(deskWords, false);
  const withdrawn = withdrawnOf(city, records);
  const listings: Listing[] = [];
  const down: Listing[] = [];
  for (const held of records) {
    if (held.header.to !== city || !state.residents.has(held.header.by)) continue;
    const listing = parseListing(held);
    if (!listing || withdrawn.has(listing.id)) continue;
    (takenDown.has(listing.id) ? down : listings).push(listing);
  }
  listings.sort((a, b) => b.at - a.at);
  down.sort((a, b) => b.at - a.at);
  return { listings, defaults, notDefault, deskShown, deskHidden, takenDown, withdrawn, down };
}

/** The apps withdrawn by their publishers: per path, the latest app/withdrawal says. */
export function withdrawnOf(city: string, records: readonly HeldRecord[]): Set<string> {
  const latest = new Map<string, { at: number; ok: boolean }>();
  for (const { header, body } of records) {
    if (header.type !== WITHDRAWAL_TYPE || header.to !== city || !body || typeof body.ok !== "boolean") continue;
    const id = appId(header.by, header.key);
    if (body.app !== id) continue;
    const at = Number(header.at);
    if ((latest.get(id)?.at ?? -1) < at) latest.set(id, { at, ok: body.ok });
  }
  return new Set([...latest].filter(([, x]) => x.ok).map(([id]) => id));
}

/** The body an app/withdrawal is written with; `ok: false` puts the app back. */
export function withdrawalBody(publisher: string, name: string, ok: boolean): ValueMap {
  return { app: appId(publisher, name), ok };
}

export type PublishedStatus = "published" | "takenDown" | "withdrawn";

/** One app as its publisher sees it: every version, newest first, and where it stands. */
export interface PublishedApp {
  readonly id: string;
  readonly name: string;
  readonly latest: Listing;
  readonly versions: readonly Listing[];
  /** When its first version was published. */
  readonly first: number;
  readonly status: PublishedStatus;
}

/**
 * Folds one publisher's app/listing history in a city (a query with `all`)
 * into their apps, newest first; `market` is the city's workshop as it
 * stands, for what was taken down or withdrawn.
 */
export function publishedBy(
  publisher: string,
  history: readonly HeldRecord[],
  market: Pick<Market, "takenDown" | "withdrawn">,
): PublishedApp[] {
  const byName = new Map<string, Listing[]>();
  for (const held of history) {
    const listing = parseListing(held);
    if (!listing || listing.publisher !== publisher) continue;
    byName.set(listing.name, [...(byName.get(listing.name) ?? []), listing]);
  }
  const apps: PublishedApp[] = [];
  for (const [name, list] of byName) {
    const versions = [...list].sort((a, b) => b.at - a.at);
    const latest = versions[0] as Listing;
    const status: PublishedStatus = market.takenDown.has(latest.id)
      ? "takenDown"
      : market.withdrawn.has(latest.id)
        ? "withdrawn"
        : "published";
    apps.push({ id: latest.id, name, latest, versions, first: (versions.at(-1) as Listing).at, status });
  }
  return apps.sort((a, b) => b.latest.at - a.latest.at);
}

/** The CID of a bundle's code, as raw bytes. */
export function codeCid(code: string): string {
  return Cid.of(RAW, utf8(code)).toString();
}

/**
 * What an app's code says it needs, read from the bundle itself, not typed in
 * (0135): the city services it injects (`svc.<name>` in `inject`), and the
 * grants it asks for, exported as `grants` in the shape of a row's intercept
 * (`keys.types`, `data.read`, `data.write`).
 */
export interface Manifest {
  readonly services: readonly string[];
  readonly grants: Readonly<Record<string, unknown>>;
  /** The record types the app declares as its own (packages/app-kit types.ts, zumind 0168): each a type and what it is called. */
  readonly types: readonly { readonly type: string; readonly word: string; readonly reach: string; readonly growth: string }[];
}

export class ManifestError extends Error {
  override name = "ManifestError";
}

/** Evaluates a bundle in its own compartment and reads its manifest; throws ManifestError when it is not a plugin. */
export function manifestOf(code: string): Manifest {
  let exports: unknown;
  try {
    exports = evaluateBundle("manifest", code, { shared: MARKET_SHARED, print: () => {} });
  } catch (err) {
    throw new ManifestError(err instanceof Error ? err.message : String(err));
  }
  // A plugin is a function, or an object with apply (as the compartment's facade takes them).
  const plugin = exports as { apply?: unknown; inject?: unknown; grants?: unknown; types?: unknown } | null;
  const isPlugin = typeof plugin === "function" || (plugin !== null && typeof plugin === "object" && typeof plugin.apply === "function");
  if (!isPlugin || plugin === null) throw new ManifestError("the bundle does not export a plugin");
  const old = outdated(plugin.inject);
  if (old !== undefined) throw new ManifestError(`the bundle ${old}`);
  const grants = plugin.grants ?? {};
  if (grants === null || typeof grants !== "object" || Array.isArray(grants)) throw new ManifestError("grants is not an object");
  const declared: unknown = plugin.types ?? [];
  if (!Array.isArray(declared)) throw new ManifestError("types is not a list");
  const cloned: unknown = JSON.parse(JSON.stringify(declared));
  if (!Array.isArray(cloned)) throw new ManifestError("types is not a list");
  const types = cloned.map((d) => {
    const x = (d ?? {}) as Record<string, unknown>;
    if (typeof x.type !== "string" || typeof x.word !== "string" || typeof x.reach !== "string" || typeof x.growth !== "string") {
      throw new ManifestError("a declared type needs type, word, reach and growth");
    }
    return { ...x, type: x.type, word: x.word, reach: x.reach, growth: x.growth };
  });
  // A plain copy: what the compartment made stays there.
  return { services: servicesOf(plugin.inject), grants: JSON.parse(JSON.stringify(grants)) as Record<string, unknown>, types };
}

/**
 * Services pol has renamed, by the name a bundle built for an older pol knows them by: pol's own door for apps was
 * `slots` until the root's `slots` went to dsh's slot registry (packages/ui), and is `views` now.
 */
const RENAMED: Readonly<Record<string, string>> = { slots: "views" };

/**
 * What is wrong with a plugin whose `inject` names a service by a name pol no longer gives it, said after the
 * plugin's name; undefined when nothing is. Run as it is, such a plugin waits for a service that never comes, or
 * is handed one that is not for it, and shows nothing; it is refused with this instead.
 */
export function outdated(inject: unknown): string | undefined {
  for (const name of namesIn(inject)) {
    const now = typeof name === "string" && Object.hasOwn(RENAMED, name) ? RENAMED[name] : undefined;
    if (now !== undefined)
      return `was built for an older pol: it asks for ${name}, which pol calls ${now} now; its publisher has to build it again`;
  }
  return undefined;
}

/** The names in an `inject`: its array, or its keys, or its required and optional lists. */
function namesIn(inject: unknown): unknown[] {
  return Array.isArray(inject)
    ? inject
    : inject !== null && typeof inject === "object"
      ? "required" in inject || "optional" in inject
        ? [...asArray((inject as { required?: unknown }).required), ...asArray((inject as { optional?: unknown }).optional)]
        : Object.keys(inject)
      : [];
}

/** The city services in an `inject`. */
function servicesOf(inject: unknown): string[] {
  const out = new Set<string>();
  for (const name of namesIn(inject)) if (typeof name === "string" && name.startsWith("svc.")) out.add(name.slice(4));
  return [...out];
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export interface RecordAccess {
  readonly type: string;
  readonly read: boolean;
  readonly write: boolean;
  /** Signs records of this type as the person. */
  readonly sign: boolean;
}

/** The record types a grant reads, writes or signs, one entry per type. */
export function recordAccess(grants: Readonly<Record<string, unknown>>): RecordAccess[] {
  const g = grants as { keys?: { types?: unknown }; data?: { read?: unknown; write?: unknown } };
  const strings = (value: unknown): string[] => asArray(value).filter((x): x is string => typeof x === "string");
  const read = strings(g.data?.read);
  const write = strings(g.data?.write);
  const sign = strings(g.keys?.types);
  return [...new Set([...read, ...write, ...sign])].map((type) => ({
    type,
    read: read.includes(type),
    write: write.includes(type),
    sign: sign.includes(type),
  }));
}

/** The city services a bundle names in `inject.optional`; empty when it names none or cannot be read. */
export function optionalOf(code: string): readonly string[] {
  try {
    const exports = evaluateBundle("manifest", code, { shared: MARKET_SHARED, print: () => {} }) as { inject?: unknown } | null;
    const inject = exports?.inject;
    if (inject === null || typeof inject !== "object" || Array.isArray(inject)) return [];
    const optional: unknown = (inject as { optional?: unknown }).optional;
    if (!Array.isArray(optional)) return [];
    return optional.filter((x): x is string => typeof x === "string" && x.startsWith("svc.")).map((x) => x.slice(4));
  } catch {
    return [];
  }
}
