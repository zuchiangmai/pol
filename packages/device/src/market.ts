// The workshop's records (zumind 0123–0127; the record types are pol's own,
// 0110). A resident lists an app with an app/listing record written to the
// city, at the path of the app's short name; listing again at that path is a
// new version, and devices follow it (0108). A coordinator in office, or the
// city, takes an app down with app/takedown and sets a default install with
// app/default, each at the path of the app's ID, `ok: false` to undo. Only
// listings by residents show (0124); there is no review and no featured list
// (0123).

import { base32Encode, type CityState, hasRole, sha256, utf8, type ValueMap } from "@pol/zu";
import type { HeldRecord } from "./records.ts";

export const LISTING_TYPE = "app/listing";
export const TAKEDOWN_TYPE = "app/takedown";
export const DEFAULT_TYPE = "app/default";

const SHORT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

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
  /** The bundle: script text that evaluates to (require) => exports. */
  readonly code: string;
  /** What the app asks for, by service: its row's intercept once the person agrees. */
  readonly grants: Readonly<Record<string, unknown>>;
  /** The city services it uses, such as "llm" (0120). */
  readonly services: readonly string[];
  /** One of the workshop's categories: 活动, 记录, AI, 空间, 工具. */
  readonly category: string;
  /** One of the page's app icons (a-*), and one of its colors. */
  readonly icon: string;
  readonly color: string;
  readonly at: number;
}

export const CATEGORIES = ["活动", "记录", "AI", "空间", "工具"] as const;
export const COLORS = ["blue", "ink", "green", "violet", "clay", "teal", "rose"] as const;
export const APP_ICONS = ["a-wave", "a-branch", "a-book", "a-caption", "a-sheet", "a-pin", "a-quote", "a-vote", "a-cal"] as const;

/** The body a listing is written with. */
export function listingBody(
  input: Omit<Listing, "id" | "cid" | "publisher" | "at" | "services" | "category" | "icon" | "color"> &
    Partial<Pick<Listing, "services" | "category" | "icon" | "color">>,
): ValueMap {
  return {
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
    code,
    grants: grants as Record<string, unknown>,
    services,
    category: pick(body.category, CATEGORIES, "工具"),
    icon: pick(body.icon, APP_ICONS, "a-sheet"),
    color: pick(body.color, COLORS, "blue"),
    at: Number(header.at),
  };
}

export interface Market {
  /** What the city's workshop shows: listed by residents, not taken down. */
  readonly listings: readonly Listing[];
  readonly defaults: ReadonlySet<string>;
  readonly takenDown: ReadonlySet<string>;
}

/** Folds a city's app/* records, as they stand now, with its state. */
export function marketOf(city: string, records: readonly HeldRecord[], state: CityState): Market {
  const may = (by: string): boolean => by === city || hasRole(state, by, "coordinator");
  const switched = (type: string): Set<string> => {
    const on = new Set<string>();
    for (const { header, body } of records) {
      if (header.type !== type || header.to !== city || !body || !may(header.by)) continue;
      if (typeof body.app !== "string" || typeof body.ok !== "boolean" || body.app !== header.key) continue;
      if (body.ok) on.add(body.app);
    }
    return on;
  };
  const takenDown = switched(TAKEDOWN_TYPE);
  const defaults = switched(DEFAULT_TYPE);
  const listings: Listing[] = [];
  for (const held of records) {
    if (held.header.to !== city || !state.residents.has(held.header.by)) continue;
    const listing = parseListing(held);
    if (listing && !takenDown.has(listing.id)) listings.push(listing);
  }
  listings.sort((a, b) => b.at - a.at);
  return { listings, defaults, takenDown };
}
