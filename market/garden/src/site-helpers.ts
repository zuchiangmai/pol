import type { AppContext, ArchiveMaterialItem, Happening, Item, MaterialChannel, PAGE_SERVICES, Space, Take } from "@pol/app-kit";
import type { CityView } from "@pol/contract/city";
import type { Exhibit, Garden, GardenView, HostedEventItem, Published, Shown, Tree, Unpublished, Version } from "./model.ts";
import type { FeaturedRecord } from "./records.ts";
import type { Person } from "./units.ts";

export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "garden" | "data" | "random" | "files", "svc.link" | "svc.ai">;

export const DRAFT = "garden/draft";
export const STUDIO = "garden/studio";
export const LOCAL = "garden/local";
/** The largest site, without its pictures, that one publish takes (V0.2: a record had to go in one batch). */
export const TEXT_MAX = 840_000;
export const MB = 1_048_576;
export const UNDO_MAX = 200;
export const STUDIO_UNDO_MAX = 25;
export const GUIDE_KEYS = { editor: "guide-seen", upload: "guide-seen-upload" } as const;

/** Why a picture cannot be taken from a link: the city's link service names a page's picture, and nothing fetches it for the person. */
export const NO_LINK_PICTURES = "pictures are not fetched from links yet: the city's link service gives a picture's address, not its bytes";
export const NO_PLOTS = "other sites under a name are not served yet: the city's host serves only the garden at /@name";
/** Why publishing is refused to a person with no name in the city: the name is the site's address (/@name). */
export const NO_NAME = "Set your name first.";

export const ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789";
const enc = new TextEncoder();
export const bytesOf = (x: unknown): number => enc.encode(JSON.stringify(x)).length;
/** A value as a record or ctx.data keeps it: no undefined anywhere. */
export const plainValue = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
export const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
export const NO_PROOFS: Garden["proofs"] = { stamps: [], cities: [], channels: [], programs: [] };

export interface Read {
  readonly city: CityView;
  readonly people: ReadonlyMap<string, Person>;
  /** The newest name each person took (including V0.2 readings and short addresses). */
  readonly names: ReadonlyMap<string, string>;
  readonly featuredRecords: readonly Item<FeaturedRecord>[];
  readonly happenings: readonly Happening[];
  readonly archiveMaterials: readonly ArchiveMaterialItem[];
  readonly privateMaterials: readonly ArchiveMaterialItem[];
  readonly materialChannels: readonly MaterialChannel[];
  readonly takesByItemId: ReadonlyMap<string, Take>;
  readonly space: Space | undefined;
  /** The newest name the person took, as this device holds their garden/name records: their name while the host cannot be asked. */
  readonly named: string;
  /** The person's own files kept on this device and not yet on the city's host. */
  readonly waiting: ReadonlySet<string>;
}

/** What the snapshot takes from one reading, made once per reading. */
export interface FromRead {
  readonly read: Read | undefined;
  readonly shown: Shown;
  readonly pub: Published | null;
  readonly mine: Published | Unpublished | null;
  readonly versions: readonly Version[];
  readonly uploads: readonly Tree[];
  readonly lastUpload: Tree | null;
  readonly sent: ReadonlySet<string>;
  readonly proofs: Garden["proofs"];
  readonly people: ReadonlyMap<string, GardenView>;
  readonly featuredHandles: readonly string[];
  readonly hostedEvents: readonly HostedEventItem[];
  readonly exhibits: readonly Exhibit[];
}

/** Formats an event start timestamp (`ms`) into a compact local date label. */
export function formatEventDateLabel(ms: number, tz?: string): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      ...(tz ? { timeZone: tz } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** Resolves the active featured handle list signed by a current coordinator or curator. */
export function resolveFeaturedHandles(records: readonly Item<FeaturedRecord>[], city: CityView): readonly string[] {
  const allowed = new Set<string>([...(city.holders?.coordinator ?? []), ...(city.holders?.curator ?? [])]);
  let winner: Item<FeaturedRecord> | undefined;
  for (const r of records) {
    if (!allowed.has(r.by)) continue;
    if (!winner || r.at > winner.at || (r.at === winner.at && r.cid > winner.cid)) {
      winner = r;
    }
  }
  if (!winner) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of winner.body.handles) {
    const clean = raw.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/** Whether two values read the same: plain data, maps and sets, compared by what they hold. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !same(v, b.get(k))) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
/** The value as it was when it reads the same: a part of the snapshot that did not change keeps its reference. */
export const keptAs = <T>(was: T | undefined, next: T): T => (was !== undefined && same(was, next) ? was : next);
/** Each person's garden as it was when it reads the same, and the map as it was when none changed. */
export function keptPeople(
  was: ReadonlyMap<string, GardenView> | undefined,
  next: Map<string, GardenView>,
): ReadonlyMap<string, GardenView> {
  if (!was) return next;
  let changed = was.size !== next.size;
  for (const [did, view] of next) {
    const before = was.get(did);
    if (before !== undefined && same(before, view)) next.set(did, before);
    else changed = true;
  }
  return changed ? next : was;
}

/** The snapshot, keeping the previous one when nothing in it changed. */
export const keptGarden = (was: Garden, next: Garden): Garden =>
  (Object.keys(next) as (keyof Garden)[]).every((k) => Object.is(next[k], was[k])) ? was : next;
