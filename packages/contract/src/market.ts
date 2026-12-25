import { evaluateBundle, type InspectedBundle, inspectBundleInWorker } from "@pol/boot/sandbox";
import * as zu from "@pol/zu";
import { type BlobRef, base32Encode, Cid, type CityState, hasRole, isBlobRef, RAW, sha256, utf8, type Value, type ValueMap } from "@pol/zu";
import type { HeldRecord } from "./records.ts";
import * as sourceContract from "./source.ts";
import { v } from "./view.ts";

const SHARED_SOURCE: typeof sourceContract = Object.freeze({
  batch: Object.freeze(sourceContract.batch),
  cell: Object.freeze(sourceContract.cell),
  derive: Object.freeze(sourceContract.derive),
  isModel: Object.freeze(sourceContract.isModel),
  isSource: Object.freeze(sourceContract.isSource),
});

/** Base platform modules shared with workshop plugins (`@pol/zu`, `@pol/contract/source`, `@pol/view`). */
export const MARKET_SHARED: Readonly<Record<string, unknown>> = Object.freeze({
  "@pol/zu": Object.freeze({ ...zu }),
  "@pol/contract/source": SHARED_SOURCE,
  "@pol/view": Object.freeze({ v: Object.freeze(v) }),
});

export const LISTING_TYPE = "app/listing";
export const WITHDRAWAL_TYPE = "app/withdrawal";
export const TAKEDOWN_TYPE = "app/takedown";
export const DEFAULT_TYPE = "app/default";
export const DESK_TYPE = "app/desk";

/** Maximum byte size for a single-file resident bundle kept inline in `app/listing.code`; larger or chunked apps use RASL blobs. */
export const INLINE_LISTING_CODE_MAX = 16_384;

const CHUNK_PATH = /^\.\/[A-Za-z0-9_./-]+\.[cm]?js$/;

/** Normalizes a relative bundle chunk specifier (for example `"panel.js"` -> `"./panel.js"`), or returns `undefined` if unsafe. */
export function normalizeChunkPath(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const prefixed = trimmed.startsWith("./") ? trimmed : trimmed.startsWith("/") || trimmed.startsWith(".") ? trimmed : `./${trimmed}`;
  if (!CHUNK_PATH.test(prefixed)) return undefined;
  if (prefixed.includes("..") || prefixed.includes("//")) return undefined;
  return prefixed;
}

/** Version of the fixed web platform module ABI shared between the Pol shell and dynamic market plugins. */
export const WEB_PLATFORM_ABI = 1;

/** Content size and SHA-256 Subresource Integrity digest for a single built plugin asset file. */
export interface PluginFileIntegrity {
  readonly bytes: number;
  readonly integrity: string;
}

/** Per-plugin immutable release descriptor emitted by single-plugin builds and overlaid at runtime. */
export interface PluginDescriptor {
  readonly abi: number;
  readonly name: string;
  readonly rev: string;
  readonly entries: Readonly<Record<string, string>>;
  readonly external: Readonly<Record<string, readonly string[]>>;
  readonly files: Readonly<Record<string, PluginFileIntegrity>>;
  readonly lazy: readonly string[];
  readonly shipped: ShippedEntry;
}

/** Merged catalog of active web plugins served by the host or emitted alongside a site build. */
export interface PluginCatalogPayload {
  readonly abi: number;
  readonly plugins: readonly PluginDescriptor[];
  readonly specifierFiles?: Readonly<Record<string, readonly string[]>>;
}

/** An app's short name: its path, and half of its ID; it does not change once published (0135). */
export const SHORT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Short names no app is published under: an installed app's pages are at /<short name>/… (apps/web
 * shell/addresses.ts), so these are the first parts of the addresses that are someone else's. An app
 * published under one before it was here is at /app/<ID>/… instead. apps/web's tests hold the page's
 * own routes to this list.
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  ...[
    "app",
    "me",
    "notes",
    "new",
    "receive",
    "give",
    "recover",
    "upgrade",
    "link",
    "login",
    "settings",
    "vault",
    "workshop",
    "passport",
    "push",
  ],
  ...["join", "visit", "kiln", "agora", "polis", "hall", "identity", "log", "proof", "square"],
  ...["assets", "market", "directory", "near", "relay", "ping", "hub", "drop", "geo", "ns", "l10n", "ai", "stt", "watcher"],
  ...["files", "sites", "u", "p", "pod", "did"],
]);

/** A plugin's ID: the hash of its publisher's DID and its short name (zumind 0107), base32, 26 characters. */
export function appId(publisher: string, name: string): string {
  return base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);
}

const boardId = appId("pol", "board");

export function isCityBoard(nameOrId: string): boolean {
  return nameOrId === "board" || nameOrId === boardId;
}

export function boardAccess(
  view: { readonly loaded: boolean; readonly me?: string | undefined; readonly roles: readonly string[] } | undefined,
): boolean {
  return Boolean(view?.loaded && view.me && view.roles.includes("coordinator"));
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
  /** Content-addressed entry bundle blob when `code` is stored in RASL instead of inline. */
  readonly bundle?: BlobRef;
  /** Stringified CID of `bundle`, when present. */
  readonly bundleCid?: string;
  /** Combined byte size of `bundle` and all `chunks`, when stored as RASL blobs. */
  readonly bundleSize?: number;
  /** Additional relative JS chunks (`./<path>.js`) stored as content-addressed RASL blobs. */
  readonly chunks?: Readonly<Record<string, BlobRef>>;
  /** Stringified CIDs of `chunks`, keyed by normalized relative path. */
  readonly chunkCids?: Readonly<Record<string, string>>;
  /** Optional city services declared by this listing so Workshop avoids loading bundles while browsing. */
  readonly optional?: readonly string[];
  /** What the app asks for, by service: its row's intercept once the person agrees. */
  readonly grants: Readonly<Record<string, unknown>>;
  /** The city services it uses, such as "llm" (0120). */
  readonly services: readonly string[];
  /** One of the workshop's categories (`CATEGORIES`: Events, Records, AI, Spaces, or Tools). */
  readonly category: string;
  /** One of the page's app icons (a-*) with one of its colors, or one of its pictures (p-*), which has its own. */
  readonly icon: string;
  readonly color: string;
  /** Whom it is for (AUDIENCES): its tile and its card in the workshop show only to them. Empty: everyone. */
  readonly for: readonly Audience[];
  /** False for an app with no tile: it is opened from another app's page, or fills a place in one (V0.2's `desktop: false`). */
  readonly desk: boolean;
  readonly at: number;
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

type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** Precompiled built-in app manifest bundled directly into a pol build (`publisher === "pol"`). */
export type ShippedEntry = {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly category: string;
  readonly icon: string;
  readonly color: string;
  readonly default: boolean;
  readonly for: readonly Audience[];
  readonly desk: boolean;
  readonly cid: string;
  readonly grants: Readonly<Record<string, JsonValue>>;
  readonly services: readonly string[];
  readonly optional?: readonly string[];
  readonly types?: readonly {
    readonly type: string;
    readonly word: string;
    readonly reach: string;
    readonly growth: string;
    readonly sign?: string;
    readonly key?: string;
  }[];
  readonly fills?: readonly string[];
  readonly hasTile?: boolean;
};

/** In-memory catalogue of built-in pol apps carried by this build. */
export interface ShippedCatalog {
  readonly listings: readonly Listing[];
  readonly defaults: ReadonlySet<string>;
  readonly catalogued: ReadonlySet<string>;
  readonly optional: ReadonlyMap<string, readonly string[]>;
}

const FILLS_MAX = 64;

/** Converts precompiled built-in app entries into a synchronous in-memory `ShippedCatalog`. */
export function shippedCatalogOf(entries: readonly ShippedEntry[]): ShippedCatalog {
  const listings: Listing[] = [];
  const defaults = new Set<string>();
  const catalogued = new Set<string>();
  const optional = new Map<string, readonly string[]>();
  for (const entry of entries) {
    const id = appId("pol", entry.name);
    catalogued.add(id);
    if (entry.default) defaults.add(id);
    optional.set(entry.cid, entry.optional ? [...entry.optional] : []);
    const fills = entry.fills ? [...new Set(entry.fills.filter((name) => SHORT_NAME.test(name)))].sort().slice(0, FILLS_MAX) : [];
    listings.push({
      id,
      cid: entry.cid,
      publisher: "pol",
      name: entry.name,
      title: entry.title,
      summary: entry.summary,
      version: entry.version,
      notes: "",
      code: "",
      grants: entry.grants,
      services: [...entry.services],
      category: entry.category,
      icon: entry.icon,
      color: entry.color,
      for: audienceOf(entry.for),
      desk: entry.desk,
      at: 0,
      ...(entry.types && entry.types.length > 0 ? { types: entry.types } : {}),
      ...(fills.length > 0 ? { fills } : {}),
      ...(entry.hasTile ? { hasTile: true } : {}),
    });
  }
  return { listings, defaults, catalogued, optional };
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
 * V0.2 drew Embassy for an inviter who was a member.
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
  "p-pinax",
  "p-pheme",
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
  "p-grammateus",
  "p-health",
  "p-deskstaff",
  "p-kline",
  "p-orchestra",
  "p-tholos",
  "p-pithos",
] as const;
/** Whether an icon's name is a picture's: it is drawn on its own ground, and the listing's color is not used. */
export const isPicture = (icon: string): boolean => icon.startsWith("p-");

/** The body a listing is written with. */
export function listingBody(
  input: Omit<
    Listing,
    | "id"
    | "cid"
    | "publisher"
    | "at"
    | "services"
    | "category"
    | "icon"
    | "color"
    | "notes"
    | "for"
    | "desk"
    | "bundleCid"
    | "bundleSize"
    | "chunkCids"
  > &
    Partial<Pick<Listing, "services" | "category" | "icon" | "color" | "notes" | "for" | "desk">>,
): ValueMap {
  const audience = audienceOf(input.for);
  const chunkEntries = input.chunks ? Object.entries(input.chunks) : [];
  return {
    ...(input.notes ? { notes: input.notes } : {}),
    ...(audience.length > 0 ? { for: audience } : {}),
    ...(input.desk === false ? { desk: false } : {}),
    ...(input.bundle ? { bundle: input.bundle } : {}),
    ...(chunkEntries.length > 0 ? { chunks: Object.fromEntries(chunkEntries) as ValueMap } : {}),
    ...(input.types && input.types.length > 0 ? { types: input.types.map((t) => ({ ...t })) } : {}),
    ...(input.optional !== undefined ? { optional: [...input.optional] } : {}),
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
  let bundle: BlobRef | undefined;
  let bundleCid: string | undefined;
  let bundleSize: number | undefined;
  if (body.bundle !== undefined && isBlobRef(body.bundle as Value)) {
    bundle = body.bundle as BlobRef;
    bundleCid = bundle.ref.toString();
    bundleSize = Number(bundle.size);
  }
  let chunks: Record<string, BlobRef> | undefined;
  let chunkCids: Record<string, string> | undefined;
  if (isPlainRecord(body.chunks)) {
    const parsedChunks: Record<string, BlobRef> = {};
    const parsedChunkCids: Record<string, string> = {};
    let extraBytes = 0;
    let valid = true;
    for (const [k, v] of Object.entries(body.chunks)) {
      if (normalizeChunkPath(k) !== k || !isBlobRef(v as Value)) {
        valid = false;
        break;
      }
      const ref = v as BlobRef;
      parsedChunks[k] = ref;
      parsedChunkCids[k] = ref.ref.toString();
      extraBytes += Number(ref.size);
    }
    if (valid && Object.keys(parsedChunks).length > 0) {
      chunks = parsedChunks;
      chunkCids = parsedChunkCids;
      bundleSize = (bundleSize ?? 0) + extraBytes;
    }
  }
  let types: Listing["types"];
  if (Array.isArray(body.types)) {
    const validTypes: NonNullable<Listing["types"]>[number][] = [];
    for (const item of body.types) {
      if (!isPlainRecord(item)) continue;
      if (
        typeof item.type !== "string" ||
        typeof item.word !== "string" ||
        typeof item.reach !== "string" ||
        typeof item.growth !== "string"
      ) {
        continue;
      }
      validTypes.push({
        type: item.type,
        word: item.word,
        reach: item.reach,
        growth: item.growth,
        ...(typeof item.sign === "string" ? { sign: item.sign } : {}),
        ...(typeof item.key === "string" ? { key: item.key } : {}),
      });
    }
    if (validTypes.length > 0) types = validTypes;
  }
  const optional =
    Array.isArray(body.optional) && body.optional.every((x): x is string => typeof x === "string") ? [...body.optional] : undefined;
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
    ...(bundle && bundleCid !== undefined && bundleSize !== undefined ? { bundle, bundleCid, bundleSize } : {}),
    ...(chunks && chunkCids ? { chunks, chunkCids } : {}),
    ...(types ? { types } : {}),
    ...(optional !== undefined ? { optional } : {}),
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
  /** The apps taken down, as listed: what a coordinator may put back (Embassy's city apps view). */
  readonly down: readonly Listing[];
}

/** Folds a city's app/* records, as they stand now, with its state. */
export function marketOf(city: string, records: readonly HeldRecord[], state: CityState): Market {
  const may = (by: string): boolean => by === city || hasRole(state, by, "coordinator");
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

function validateManifestParts(raw: InspectedBundle): Manifest {
  const old = outdated(raw.inject);
  if (old !== undefined) throw new ManifestError(`the bundle ${old}`);
  if (!raw.grantsValid) throw new ManifestError("grants is not an object");
  if (!raw.typesValid) throw new ManifestError("types is not a list");
  const cloned: unknown = JSON.parse(JSON.stringify(raw.types));
  if (!Array.isArray(cloned)) throw new ManifestError("types is not a list");
  const types = cloned.map((d) => {
    const x = (d ?? {}) as Record<string, unknown>;
    if (typeof x.type !== "string" || typeof x.word !== "string" || typeof x.reach !== "string" || typeof x.growth !== "string") {
      throw new ManifestError("a declared type needs type, word, reach and growth");
    }
    return { ...x, type: x.type, word: x.word, reach: x.reach, growth: x.growth };
  });
  return { services: servicesOf(raw.inject), grants: JSON.parse(JSON.stringify(raw.grants)) as Record<string, unknown>, types };
}

/** Extracts and validates a plugin manifest from an already-evaluated module exports object. */
export function manifestFromExports(exports: unknown): Manifest {
  const plugin = exports as { apply?: unknown; inject?: unknown; grants?: unknown; types?: unknown } | null;
  const isPlugin = typeof plugin === "function" || (plugin !== null && typeof plugin === "object" && typeof plugin.apply === "function");
  if (!isPlugin || plugin === null) throw new ManifestError("the bundle does not export a plugin");
  const grants = plugin.grants ?? {};
  const grantsValid = grants !== null && typeof grants === "object" && !Array.isArray(grants);
  const declared: unknown = plugin.types ?? [];
  const typesValid = Array.isArray(declared);
  return validateManifestParts({
    inject: plugin.inject,
    grants: grantsValid ? (grants as Record<string, unknown>) : {},
    grantsValid,
    types: typesValid ? (declared as unknown[]) : [],
    typesValid,
  });
}

/** Evaluates a trusted bundle via its factory and reads its manifest; throws ManifestError when it is not a plugin. */
export function manifestOf(
  code: string,
  shared: Readonly<Record<string, unknown>> = MARKET_SHARED,
  chunks?: Readonly<Record<string, string>>,
): Manifest {
  let exports: unknown;
  try {
    exports = evaluateBundle("manifest", code, { shared, print: () => {}, ...(chunks ? { chunks } : {}) });
  } catch (err) {
    throw new ManifestError(err instanceof Error ? err.message : String(err));
  }
  return manifestFromExports(exports);
}

/** Evaluates an untrusted bundle inside an isolated Worker with preemptive timeout and reads its manifest. */
export async function manifestOfInWorker(
  code: string,
  options: { readonly timeoutMs?: number; readonly spawnTimeoutMs?: number; readonly chunks?: Readonly<Record<string, string>> } = {},
): Promise<Manifest> {
  let inspected: InspectedBundle;
  try {
    inspected = await inspectBundleInWorker(code, options);
  } catch (err) {
    throw new ManifestError(err instanceof Error ? err.message : String(err));
  }
  return validateManifestParts(inspected);
}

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

function namesIn(inject: unknown): unknown[] {
  return Array.isArray(inject)
    ? inject
    : inject !== null && typeof inject === "object"
      ? "required" in inject || "optional" in inject
        ? [...asArray((inject as { required?: unknown }).required), ...asArray((inject as { optional?: unknown }).optional)]
        : Object.keys(inject)
      : [];
}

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

function extractOptionalServices(inject: unknown): readonly string[] {
  if (inject === null || typeof inject !== "object" || Array.isArray(inject)) return [];
  const optional: unknown = (inject as { optional?: unknown }).optional;
  if (!Array.isArray(optional)) return [];
  return optional.filter((x): x is string => typeof x === "string" && x.startsWith("svc.")).map((x) => x.slice(4));
}

/**
 * Statically scans bundle text for literal `optional: ["svc.<name>", ...]` without executing JavaScript.
 * Returns `undefined` only when `optional:` is present with a non-literal dynamic expression.
 */
export function scanOptionalServices(code: string): readonly string[] | undefined {
  if (!code.includes("optional")) return [];
  const skipWs = (pos: number): number => {
    let i = pos;
    while (i < code.length && /\s/.test(code[i] ?? "")) i += 1;
    return i;
  };
  const readQuoted = (pos: number): { readonly value: string; readonly next: number } | undefined => {
    const q = code[pos];
    if (q !== '"' && q !== "'" && q !== "`") return undefined;
    let out = "";
    let i = pos + 1;
    while (i < code.length) {
      const ch = code[i] ?? "";
      if (ch === "\\") {
        const esc = code[i + 1] ?? "";
        out += esc;
        i += 2;
        continue;
      }
      if (q === "`" && ch === "$" && code[i + 1] === "{") return undefined;
      if (ch === q) return { value: out, next: i + 1 };
      out += ch;
      i += 1;
    }
    return undefined;
  };
  const pattern = /(?:["']optional["']|\boptional\b)\s*:/g;
  const found = new Set<string>();
  let matchedAny = false;
  for (const match of code.matchAll(pattern)) {
    matchedAny = true;
    let i = skipWs((match.index ?? 0) + match[0].length);
    if (code[i] !== "[") return undefined;
    i = skipWs(i + 1);
    while (i < code.length && code[i] !== "]") {
      const str = readQuoted(i);
      if (!str) return undefined;
      if (str.value.startsWith("svc.")) found.add(str.value.slice(4));
      i = skipWs(str.next);
      if (code[i] === ",") i = skipWs(i + 1);
      else if (code[i] !== "]") return undefined;
    }
    if (code[i] !== "]") return undefined;
  }
  return matchedAny ? [...found] : [];
}

/** Extracts `inject.optional` city service names from an already-evaluated module exports object. */
export function optionalFromExports(exports: unknown): readonly string[] {
  const plugin = exports as { inject?: unknown } | null;
  return extractOptionalServices(plugin?.inject);
}

/** The city services a trusted bundle names in `inject.optional`; empty when it names none or cannot be read. */
export function optionalOf(
  code: string,
  shared: Readonly<Record<string, unknown>> = MARKET_SHARED,
  chunks?: Readonly<Record<string, string>>,
): readonly string[] {
  try {
    const exports = evaluateBundle("manifest", code, { shared, print: () => {}, ...(chunks ? { chunks } : {}) }) as {
      inject?: unknown;
    } | null;
    return extractOptionalServices(exports?.inject);
  } catch {
    return [];
  }
}

/** Reads `inject.optional` city services of an untrusted bundle inside an isolated Worker without main-thread execution. */
export async function optionalOfInWorker(
  code: string,
  options: { readonly timeoutMs?: number; readonly spawnTimeoutMs?: number; readonly chunks?: Readonly<Record<string, string>> } = {},
): Promise<readonly string[]> {
  try {
    const inspected = await inspectBundleInWorker(code, options);
    return extractOptionalServices(inspected.inject);
  } catch {
    return [];
  }
}

const PLUGIN_REV = /^[a-f0-9]{12,64}$/;
const SHA256_INTEGRITY = /^sha256-[A-Za-z0-9+/=]+$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSafePluginPath(path: string): boolean {
  if (!path.startsWith("/assets/plugins/")) return false;
  if (path.includes("\\") || path.includes("?") || path.includes("#") || path.includes("//")) return false;
  return !path.split("/").some((segment) => segment === "..");
}

function isSafeAssetPath(path: string): boolean {
  if (!path.startsWith("/assets/")) return false;
  if (path.includes("\\") || path.includes("?") || path.includes("#") || path.includes("//")) return false;
  return !path.split("/").some((segment) => segment === "..");
}

function parseShippedEntry(raw: unknown): ShippedEntry | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const { name, title, summary, version, category, icon, color, cid, grants, services } = raw;
  if (typeof name !== "string" || !SHORT_NAME.test(name)) return undefined;
  if (
    typeof title !== "string" ||
    typeof summary !== "string" ||
    typeof version !== "string" ||
    typeof category !== "string" ||
    typeof icon !== "string" ||
    typeof color !== "string" ||
    typeof cid !== "string" ||
    cid.length === 0
  ) {
    return undefined;
  }
  if (typeof raw.default !== "boolean" || typeof raw.desk !== "boolean") return undefined;
  if (!Array.isArray(raw.for) || !isPlainRecord(grants) || !Array.isArray(services)) return undefined;
  if (!services.every((item): item is string => typeof item === "string")) return undefined;

  let optional: readonly string[] | undefined;
  if (raw.optional !== undefined) {
    if (!Array.isArray(raw.optional) || !raw.optional.every((item): item is string => typeof item === "string")) return undefined;
    optional = [...raw.optional];
  }

  let fills: readonly string[] | undefined;
  if (raw.fills !== undefined) {
    if (!Array.isArray(raw.fills) || !raw.fills.every((item): item is string => typeof item === "string")) return undefined;
    fills = [...raw.fills];
  }

  let hasTile: boolean | undefined;
  if (raw.hasTile !== undefined) {
    if (typeof raw.hasTile !== "boolean") return undefined;
    hasTile = raw.hasTile;
  }

  let types: ShippedEntry["types"];
  if (raw.types !== undefined) {
    if (!Array.isArray(raw.types)) return undefined;
    const parsedTypes: NonNullable<ShippedEntry["types"]>[number][] = [];
    for (const item of raw.types) {
      if (!isPlainRecord(item)) return undefined;
      if (
        typeof item.type !== "string" ||
        typeof item.word !== "string" ||
        typeof item.reach !== "string" ||
        typeof item.growth !== "string"
      ) {
        return undefined;
      }
      if (item.sign !== undefined && typeof item.sign !== "string") return undefined;
      if (item.key !== undefined && typeof item.key !== "string") return undefined;
      parsedTypes.push({
        type: item.type,
        word: item.word,
        reach: item.reach,
        growth: item.growth,
        ...(item.sign !== undefined ? { sign: item.sign } : {}),
        ...(item.key !== undefined ? { key: item.key } : {}),
      });
    }
    types = parsedTypes;
  }

  return {
    name,
    title,
    summary,
    version,
    category,
    icon,
    color,
    default: raw.default,
    for: audienceOf(raw.for),
    desk: raw.desk,
    cid,
    grants: grants as Readonly<Record<string, JsonValue>>,
    services: [...services],
    ...(optional !== undefined ? { optional } : {}),
    ...(types !== undefined ? { types } : {}),
    ...(fills !== undefined ? { fills } : {}),
    ...(hasTile !== undefined ? { hasTile } : {}),
  };
}

/** Validates an untrusted JSON value as a `PluginDescriptor` at system boundaries. */
export function parsePluginDescriptor(raw: unknown): PluginDescriptor | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const { abi, name, rev, entries, external, files, lazy, shipped } = raw;
  if (typeof abi !== "number" || !Number.isInteger(abi) || abi <= 0) return undefined;
  if (typeof name !== "string" || !SHORT_NAME.test(name)) return undefined;
  if (typeof rev !== "string" || !PLUGIN_REV.test(rev)) return undefined;
  if (!isPlainRecord(entries) || !isPlainRecord(external) || !isPlainRecord(files) || !Array.isArray(lazy)) return undefined;

  const modelId = `@pol-market/${name}`;
  const viewId = `@pol-view/${name}`;
  const allowedEntryIds = new Set([modelId, viewId]);
  const parsedEntries: Record<string, string> = {};
  for (const [id, path] of Object.entries(entries)) {
    if (!allowedEntryIds.has(id) || typeof path !== "string" || !isSafePluginPath(path)) return undefined;
    parsedEntries[id] = path;
  }
  if (!Object.hasOwn(parsedEntries, modelId)) return undefined;

  const parsedExternal: Record<string, readonly string[]> = {};
  for (const [id, specs] of Object.entries(external)) {
    if (!allowedEntryIds.has(id) || !Array.isArray(specs)) return undefined;
    if (!specs.every((spec): spec is string => typeof spec === "string" && spec.length > 0)) return undefined;
    parsedExternal[id] = [...specs];
  }

  const parsedFiles: Record<string, PluginFileIntegrity> = {};
  for (const [path, meta] of Object.entries(files)) {
    if (!isSafePluginPath(path) || !isPlainRecord(meta)) return undefined;
    const { bytes, integrity } = meta;
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes <= 0) return undefined;
    if (typeof integrity !== "string" || !SHA256_INTEGRITY.test(integrity)) return undefined;
    parsedFiles[path] = { bytes, integrity };
  }

  for (const entryPath of Object.values(parsedEntries)) {
    if (!Object.hasOwn(parsedFiles, entryPath)) return undefined;
  }

  const parsedLazy: string[] = [];
  for (const item of lazy) {
    if (typeof item !== "string" || !Object.hasOwn(parsedFiles, item)) return undefined;
    parsedLazy.push(item);
  }

  const parsedShipped = parseShippedEntry(shipped);
  if (!parsedShipped || parsedShipped.name !== name) return undefined;

  return {
    abi,
    name,
    rev,
    entries: parsedEntries,
    external: parsedExternal,
    files: parsedFiles,
    lazy: parsedLazy,
    shipped: parsedShipped,
  };
}

/** Validates an untrusted JSON value as a `PluginCatalogPayload` at system boundaries. */
export function parsePluginCatalog(raw: unknown): PluginCatalogPayload | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const { abi, plugins, specifierFiles } = raw;
  if (typeof abi !== "number" || !Number.isInteger(abi) || abi <= 0) return undefined;
  if (!Array.isArray(plugins)) return undefined;

  const seen = new Set<string>();
  const parsedPlugins: PluginDescriptor[] = [];
  for (const item of plugins) {
    const parsed = parsePluginDescriptor(item);
    if (!parsed || parsed.abi !== abi || seen.has(parsed.name)) return undefined;
    seen.add(parsed.name);
    parsedPlugins.push(parsed);
  }

  let parsedSpecifierFiles: Record<string, readonly string[]> | undefined;
  if (specifierFiles !== undefined) {
    if (!isPlainRecord(specifierFiles)) return undefined;
    parsedSpecifierFiles = {};
    for (const [spec, paths] of Object.entries(specifierFiles)) {
      if (spec.length === 0 || !Array.isArray(paths)) return undefined;
      if (!paths.every((path): path is string => typeof path === "string" && isSafeAssetPath(path))) return undefined;
      parsedSpecifierFiles[spec] = [...paths];
    }
  }

  return {
    abi,
    plugins: parsedPlugins,
    ...(parsedSpecifierFiles !== undefined ? { specifierFiles: parsedSpecifierFiles } : {}),
  };
}
