import { compareCid } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { AppServices } from "../context.ts";
import type { Item, RecordType } from "../record.ts";
import { type SourceName, sameSource } from "./source.ts";

export const LINK_TYPE = "v02/link";
const STAND_IN = "did:v02:";
const V02_ID = /^[0-9a-f]{64}$/;
const REFERRED = ["ev/event", "arc/item", "tape/take", "live/say", "arc/deck"] as const;
const EVENT = "ev/event";
const WHOLE_PATH = new Set(["site/card"]);
const KEYED_BY_REF = new Set([
  "ev/join",
  "ev/review",
  "ev/hosts",
  "ev/edit",
  "ev/trash",
  "live/lean",
  "live/hide",
  "live/mark",
  "live/answer",
]);
const REF_FIELDS = new Set(["event", "item", "take", "deck"]);
const REF_LISTS = new Set(["from"]);

const classOf = (type: string): string => type.slice(0, Math.max(0, type.indexOf("/")));
const names = (list: readonly string[], type: string): boolean => list.includes(type) || list.includes(`${classOf(type)}/*`);

/** The stand-in a V0.2 identity is written as until its person signs with a DID of their own. */
export const standIn = (id: string): string => `${STAND_IN}${id}`;
/** The V0.2 identity a stand-in is written for; undefined for any other DID. */
export function oldIdOf(did: string): string | undefined {
  const id = did.startsWith(STAND_IN) ? did.slice(STAND_IN.length) : "";
  return V02_ID.test(id) ? id : undefined;
}
export const isStandIn = (did: string): boolean => oldIdOf(did) !== undefined;

/** Who continues which V0.2 identity, from the city's v02/link records. */
export interface V02Links {
  /** The DID a stand-in's person signs with now; any other DID, and a stand-in nobody continues, as it is. */
  did(did: string): string;
  /** A ref `<did>~<key>` with its DID taken through `did`. */
  ref(ref: string): string;
  /** The V0.2 identity a DID continues, as the city says. */
  old(did: string): string | undefined;
}

const splitRef = (text: string): [string, string] | undefined => {
  const at = text.indexOf("~");
  return at > 0 && at < text.length - 1 ? [text.slice(0, at), text.slice(at + 1)] : undefined;
};

/** What the readers here read of a record the city holds (a HeldRecord has it): its CID, its header and its body. */
export interface V02Held {
  readonly cid: { toString(): string };
  readonly header: {
    readonly type: string;
    readonly by: string;
    readonly to?: string | undefined;
    readonly key: string;
    readonly at: number | bigint;
  };
  readonly body: unknown;
}

/** A record of some type as the reading compares it with the entries: who signed it, at what key, and its body. */
export interface RealRecord {
  readonly by: string;
  readonly key: string;
  readonly body: unknown;
}

/** The links the city vouches for: for each old identity, the DID in the newest v02/link the city itself signed. */
export function linksOf(held: readonly V02Held[], city: string): V02Links {
  const best = new Map<string, { did: string; at: number; cid: string }>();
  for (const r of held) {
    const { header, body } = r;
    if (header.type !== LINK_TYPE || header.by !== city || header.to !== city) continue;
    if (!V02_ID.test(header.key) || !isMap(body) || body.id !== header.key) continue;
    const did = body.did;
    if (typeof did !== "string" || !did.startsWith("did:") || isStandIn(did)) continue;
    const at = Number(header.at);
    const cid = r.cid.toString();
    const was = best.get(header.key);
    if (!was || at > was.at || (at === was.at && compareCid(cid, was.cid) > 0)) best.set(header.key, { did, at, cid });
  }
  const olds = new Map<string, { id: string; at: number }>();
  for (const [id, x] of best) {
    const was = olds.get(x.did);
    if (!was || x.at < was.at) olds.set(x.did, { id, at: x.at });
  }
  const did = (d: string): string => {
    const id = oldIdOf(d);
    return id === undefined ? d : (best.get(id)?.did ?? d);
  };
  return {
    did,
    ref: (text) => {
      const parts = splitRef(text);
      return parts ? `${did(parts[0])}~${parts[1]}` : text;
    },
    old: (d) => olds.get(d)?.id,
  };
}

export const NO_LINKS: V02Links = { did: (d) => d, ref: (r) => r, old: () => undefined };

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** One city-signed entry, checked as far as its envelope goes. */
export interface V02Entry {
  readonly cid: string;
  readonly type: string;
  readonly key: string;
  readonly author: string;
  readonly at: number;
  readonly body: Record<string, unknown>;
  readonly id: string;
  readonly listed: boolean | undefined;
}

/** Whether a body is a reading's (zumind 0165): its v02 names the author's V0.2 identity. Only the city's counts. */
export function isReadingBody(body: unknown): boolean {
  const v02 = isMap(body) ? body.v02 : undefined;
  return isMap(v02) && typeof v02.by === "string";
}

/** Whether a record is the city's reading of a V0.2 record, not a record of the city's own or anyone's. */
export const isReading = (r: { readonly by: string; readonly body: unknown }, city: string): boolean =>
  city !== "" && r.by === city && isReadingBody(r.body);

/** The V0.2 record id a body says it was carried from (its v02.id); undefined for a body V0.3 made. */
export function v02IdOf(body: unknown): string | undefined {
  const v02 = isMap(body) ? body.v02 : undefined;
  return isMap(v02) && typeof v02.id === "string" && v02.id !== "" ? v02.id : undefined;
}

export function cutFieldsOf(body: unknown): ReadonlySet<string> | undefined {
  const v02 = isMap(body) ? body.v02 : undefined;
  const cut = isMap(v02) ? v02.cut : undefined;
  if (!Array.isArray(cut) || cut.length === 0) return undefined;
  const names = cut.filter((x): x is string => typeof x === "string" && x !== "");
  return names.length > 0 ? new Set(names) : undefined;
}

/**
 * The entry a reading is, when the city signed it to itself and its v02 reads (isReading); undefined otherwise.
 */
export function readEntry(held: V02Held, city: string): V02Entry | undefined {
  const { header, body } = held;
  if (header.by !== city || header.to !== city || header.type === LINK_TYPE || !isMap(body) || !isMap(body.v02)) return undefined;
  const { by: author, key, at, from, listed } = body.v02;
  if (typeof key !== "string" || key === "") return undefined;
  if (typeof author !== "string" || !V02_ID.test(author)) return undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at)) return undefined;
  if (from !== undefined && !(Array.isArray(from) && from.every((x) => typeof x === "string"))) return undefined;
  const id = v02IdOf(body);
  if (id === undefined) return undefined;
  const type = header.type;
  if (type === "ev/event" ? typeof listed !== "boolean" : listed !== undefined && typeof listed !== "boolean") return undefined;
  return { cid: held.cid.toString(), type, key, author, at, body, id, listed: typeof listed === "boolean" ? listed : undefined };
}

/** What the city keeps from V0.2, read once. */
export interface V02Archive {
  readonly links: V02Links;
  /**
   * Where the record a ref names is now: the record its author signed again in its place, the city's own record of
   * an event V0.2 took in from elsewhere, the city's own record of an event it took over (same `v02.id`, which
   * stands even when its author signs it again later), or where it was.
   */
  here(ref: string): string;
  /**
   * What led to the record at a ref before it took their place: each entry's ref as the city kept it, its V0.2 id,
   * and the ref of a record that gave way with it. An old link to any of them leads to this record. None: empty.
   */
  was(ref: string): readonly string[];
  /** Every entry of the kind, as items; one whose body does not fit the kind is dropped and counted. */
  of<T>(kind: RecordType<T>): Item<T>[];
  /**
   * The real records and the entries of the kind their authors have not signed again, newest first. For events, an
   * entry the city's own record stands for is not in it, nor the record of whoever signed that entry again.
   */
  with<T>(kind: RecordType<T>, real: readonly Item<T>[]): Item<T>[];
  /** Whether a real ev/event took the place of an entry V0.2 had listed on the city's calendar. */
  listedBefore(event: Pick<Item<unknown>, "by" | "body" | "archived">): boolean;
  /** How many entries did not read: a malformed envelope, or a body that does not fit its kind (of the kinds asked so far). */
  readonly dropped: number;
}

const srcOf = (body: unknown): SourceName | undefined => (isMap(body) && isMap(body.src) ? (body.src as SourceName) : undefined);
const named = (src: SourceName): string => `${src.from}\n${src.id}`;

interface Stands {
  readonly at: Map<string, string>;
  readonly gone: Map<string, string>;
}

function moveRefs(type: string, key: string, body: Record<string, unknown>, here: (ref: string) => string) {
  const out: Record<string, unknown> = { ...body };
  for (const [field, value] of Object.entries(body)) {
    if (REF_FIELDS.has(field) && typeof value === "string") out[field] = here(value);
    else if (REF_LISTS.has(field) && Array.isArray(value)) out[field] = value.map((x) => (typeof x === "string" ? here(x) : x));
  }
  return { key: KEYED_BY_REF.has(type) ? here(key) : key, body: out };
}

function follows<T>(type: string, item: Item<T>, here: (ref: string) => string): Item<T> {
  if (!isMap(item.body)) return item;
  const at = moveRefs(type, item.key, item.body, here);
  const same =
    at.key === item.key && Object.entries(at.body).every(([field, value]) => value === (item.body as Record<string, unknown>)[field]);
  return same ? item : { ...item, key: at.key, body: at.body as T };
}

/**
 * Reads what the city keeps from V0.2 (city: the city's DID). `read` names the record types whose readings the
 * caller reads: a type (`site/card`), or every type of a class (`ev/*`). `follow` names the types whose records
 * others point at, for `here` to follow: unless said, those of ev/event, arc/item and tape/take that `read` names.
 * The readings of both are asked for and no others, one query for each name (a type whose class is named whole is
 * not asked for again): a caller that reads several kinds of a class names the class. Asking the archive for a
 * kind that was not named throws: its readings were never fetched.
 */
export async function readV02(
  store: AppServices["store"],
  city: string,
  read: readonly string[],
  follow: readonly string[] = REFERRED.filter((type) => names(read, type)),
): Promise<V02Archive> {
  if (city === "") return emptyArchive();
  const all = [...new Set([...read, ...follow])];
  const asked = all.filter((type) => type.endsWith("/*") || !all.includes(`${classOf(type)}/*`));
  const [vouched, ...sets] = await Promise.all([
    store.query({ type: LINK_TYPE, to: city, by: city }),
    ...asked.map((type) => store.query({ type, to: city, by: city })),
  ]);
  const held = sets.flat();
  const kept = new Set<string>();
  for (const h of held) {
    const e = readEntry(h, city);
    if (e) kept.add(e.type);
  }
  const wanted = follow.filter((type) => kept.has(type));
  const reals = await Promise.all(wanted.map((type) => store.query({ type, to: city })));
  const real = new Map(
    wanted.map((type, i) => [
      type,
      (reals[i] ?? []).map((h) => ({ by: h.header.by, key: h.header.key, body: h.body })).filter((r) => !isReading(r, city)),
    ]),
  );
  const archive = v02ArchiveOf([...held, ...vouched], real, city, follow);
  const fetched = (type: string): void => {
    if (!names(all, type)) throw new Error(`readV02 was not asked for the readings of ${type}`);
  };
  return {
    links: archive.links,
    here: archive.here,
    was: archive.was,
    of: (kind) => {
      fetched(kind.type);
      return archive.of(kind);
    },
    with: (kind, items) => {
      fetched(kind.type);
      return archive.with(kind, items);
    },
    listedBefore: (event) => {
      fetched(EVENT);
      return archive.listedBefore(event);
    },
    get dropped() {
      return archive.dropped;
    },
  };
}

/**
 * The reading itself, from the records the city holds: its readings (isReading) and v02/link records (`held`; others
 * are left alone), and the real records of the types `follow` names (`real`, by type; a type missing is read as
 * having none; a reading among them is left alone).
 * Pure: the same records give the same archive.
 */
export function v02ArchiveOf(
  held: readonly V02Held[],
  real: ReadonlyMap<string, readonly RealRecord[]>,
  city: string,
  follow: readonly string[] = REFERRED,
): V02Archive {
  if (city === "") return emptyArchive();
  const links = linksOf(held, city);
  let dropped = 0;
  const grouped = new Map<string, Reading[]>();
  for (const h of held) {
    if (!isReading({ by: h.header.by, body: h.body }, city)) continue;
    const entry = readEntry(h, city);
    if (!entry) {
      dropped++;
      continue;
    }
    const cut = cutFieldsOf(entry.body);
    const reading: Reading = {
      entry,
      bodyCut: cut?.has("body") === true,
      cutCount: cut?.size ?? 0,
      signed: Number(h.header.at),
      headerKey: h.header.key,
    };
    const slot = `${entry.type}\n${entry.id}`;
    const list = grouped.get(slot);
    if (list) list.push(reading);
    else grouped.set(slot, [reading]);
  }
  const orderedSlots: { readonly best: Reading; readonly list: readonly Reading[] }[] = [];
  for (const list of grouped.values()) {
    list.sort(compareReading);
    const best = list[0];
    if (best) orderedSlots.push({ best, list });
  }
  orderedSlots.sort((a, b) => a.best.entry.at - b.best.entry.at || compareCid(a.best.entry.cid, b.best.entry.cid));
  const slotsByType = new Map<string, (readonly Reading[])[]>();
  const byType = new Map<string, V02Entry[]>();
  for (const { best, list } of orderedSlots) {
    const type = best.entry.type;
    const slots = slotsByType.get(type);
    if (slots) slots.push(list);
    else slotsByType.set(type, [list]);
    const entries = byType.get(type);
    if (entries) entries.push(best.entry);
    else byType.set(type, [best.entry]);
  }

  const again = (type: string, all: readonly RealRecord[]): Stands => {
    const real = all.filter((r) => !isReading(r, city));
    const at = new Map<string, string>();
    const gone = new Map<string, string>();
    const entries = byType.get(type) ?? [];
    const wanted = new Map(entries.map((e) => [e.id, links.did(standIn(e.author))]));
    const byPath = new Map(entries.map((e) => [`${links.did(standIn(e.author))}~${e.key}`, e.id]));
    for (const r of real) {
      const id = WHOLE_PATH.has(type) ? byPath.get(`${r.by}~${r.key}`) : v02IdOf(r.body);
      if (id !== undefined && wanted.get(id) === r.by) at.set(id, `${r.by}~${r.key}`);
    }
    if (type !== EVENT) return { at, gone };
    const own = new Map<string, { by: string; key: string; src: SourceName }[]>();
    const taken = new Map<string, string>();
    for (const r of real) {
      if (r.by !== city) continue;
      const src = srcOf(r.body);
      if (src !== undefined) own.set(named(src), [...(own.get(named(src)) ?? []), { by: r.by, key: r.key, src }]);
      const id = v02IdOf(r.body);
      if (id !== undefined) taken.set(id, `${r.by}~${r.key}`);
    }
    if (own.size === 0 && taken.size === 0) return { at, gone };
    for (const e of entries) {
      const src = srcOf(e.body);
      const bySource = src === undefined ? undefined : own.get(named(src))?.find((o) => sameSource(o.src, src));
      const cityRef = bySource === undefined ? taken.get(e.id) : `${bySource.by}~${bySource.key}`;
      if (cityRef === undefined) continue;
      const signed = at.get(e.id);
      if (signed !== undefined && signed !== cityRef) gone.set(signed, cityRef);
      at.set(e.id, cityRef);
    }
    return { at, gone };
  };
  const moved = new Map<string, string>();
  const led = new Map<string, Set<string>>();
  const lead = (now: string, ...from: string[]): void => {
    const had = led.get(now) ?? new Set<string>();
    for (const x of from) if (x !== now) had.add(x);
    led.set(now, had);
  };
  for (const type of follow) {
    if ((byType.get(type)?.length ?? 0) === 0) continue;
    const stands = again(type, real.get(type) ?? []);
    for (const e of byType.get(type) ?? []) {
      const now = stands.at.get(e.id);
      if (now === undefined) continue;
      const kept = `${standIn(e.author)}~${e.key}`;
      moved.set(kept, now);
      lead(now, kept, e.id);
    }
    for (const [signed, now] of stands.gone) {
      moved.set(signed, now);
      lead(now, signed);
    }
  }
  const here = (ref: string): string => moved.get(ref) ?? ref;

  const parsed = new Map<string, Item<unknown>[]>();
  const of = <T>(kind: RecordType<T>): Item<T>[] => {
    const had = parsed.get(kind.type);
    if (had) return had as Item<T>[];
    const out: Item<T>[] = [];
    for (const candidates of slotsByType.get(kind.type) ?? []) {
      for (const candidate of candidates) {
        const e = candidate.entry;
        if (!kind.fits(e.body)) {
          dropped++;
          continue;
        }
        const at = moveRefs(kind.type, e.key, e.body, here);
        out.push({
          cid: e.cid,
          by: standIn(e.author),
          key: at.key,
          at: e.at,
          to: city,
          body: at.body as T,
          pending: false,
          archived: true,
          ...(e.listed === undefined ? {} : { listed: e.listed }),
        });
        break;
      }
    }
    parsed.set(kind.type, out as Item<unknown>[]);
    return out;
  };
  const listedIds = new Map((byType.get("ev/event") ?? []).filter((e) => e.listed === true).map((e) => [e.id, e.author]));

  return {
    links,
    here,
    was: (ref) => [...(led.get(ref) ?? [])],
    of,
    with<T>(kind: RecordType<T>, given: readonly Item<T>[]): Item<T>[] {
      const real = given.filter((r) => r.archived !== true && !isReading(r, city));
      const stands = again(kind.type, real);
      const entries = of(kind);
      const entryById = new Map<string, Item<T>>();
      for (const e of entries) {
        const id = v02IdOf(e.body);
        if (id !== undefined) entryById.set(id, e);
      }
      const kept = entries.filter((e) => {
        const id = v02IdOf(e.body);
        return id === undefined || !stands.at.has(id);
      });
      const left = stands.gone.size === 0 ? real : real.filter((r) => !stands.gone.has(`${r.by}~${r.key}`));
      const shown = left.map((r): Item<T> => {
        const next = moved.size === 0 ? r : follows(kind.type, r, here);
        const id = v02IdOf(next.body);
        const entry = id !== undefined && stands.at.get(id) === `${r.by}~${r.key}` ? entryById.get(id) : undefined;
        if (!entry || !isMap(next.body) || !isMap(entry.body)) return next;
        const cut = cutFieldsOf(next.body);
        if (!cut) return next;
        let patched: Record<string, unknown> | undefined;
        for (const field of REF_FIELDS) {
          if (cut.has(field) && next.body[field] === undefined && typeof entry.body[field] === "string") {
            patched = patched ?? { ...next.body };
            patched[field] = entry.body[field];
          }
        }
        for (const field of REF_LISTS) {
          if (cut.has(field) && next.body[field] === undefined && Array.isArray(entry.body[field])) {
            patched = patched ?? { ...next.body };
            patched[field] = entry.body[field];
          }
        }
        return patched ? { ...next, body: patched as T } : next;
      });
      return [...shown, ...kept].sort((a, b) => b.at - a.at);
    },
    listedBefore(event) {
      if (event.archived === true) return false;
      const id = v02IdOf(event.body);
      const author = id === undefined ? undefined : listedIds.get(id);
      return author !== undefined && (event.by === city || links.did(standIn(author)) === event.by);
    },
    get dropped() {
      return dropped;
    },
  };
}

/**
 * Parse every record of `kind` from a held record slice, skipping city V0.2 readings when `city` is given.
 * Sorted deterministically newest-first by `(at, cid)`.
 */
export function parseHeld<T>(held: readonly HeldRecord[], kind: RecordType<T>, city?: string): Item<T>[] {
  const out: { readonly item: Item<T>; readonly cid: HeldRecord["cid"] }[] = [];
  for (const h of held) {
    if (h.header.type !== kind.type) continue;
    if (city !== undefined && isReading({ by: h.header.by, body: h.body }, city)) continue;
    const item = kind.parse(h);
    if (item) out.push({ item, cid: h.cid });
  }
  return out.sort((a, b) => b.item.at - a.item.at || compareCid(a.cid, b.cid)).map((x) => x.item);
}

/** Build a `V02Archive` synchronously from a held record slice (pure, no store queries). */
export function v02FromHeld(held: readonly HeldRecord[], city: string): V02Archive {
  if (city === "") return emptyArchive();
  const v02Held: HeldRecord[] = [];
  const realByType = new Map<string, RealRecord[]>();
  for (const h of held) {
    if (h.header.by === city && (h.header.type === LINK_TYPE || isReading({ by: h.header.by, body: h.body }, city))) {
      v02Held.push(h);
      continue;
    }
    if (isReading({ by: h.header.by, body: h.body }, city)) continue;
    const list = realByType.get(h.header.type) ?? [];
    list.push({ by: h.header.by, key: h.header.key, body: h.body });
    realByType.set(h.header.type, list);
  }
  return v02ArchiveOf(v02Held, realByType, city);
}

interface Reading {
  readonly entry: V02Entry;
  readonly bodyCut: boolean;
  readonly cutCount: number;
  readonly signed: number;
  readonly headerKey: string;
}

function compareReading(a: Reading, b: Reading): number {
  if (a.bodyCut !== b.bodyCut) return a.bodyCut ? 1 : -1;
  if (a.cutCount !== b.cutCount) return a.cutCount - b.cutCount;
  if (a.signed !== b.signed) return b.signed - a.signed;
  const cid = compareCid(b.entry.cid, a.entry.cid);
  if (cid !== 0) return cid;
  return a.headerKey < b.headerKey ? 1 : a.headerKey > b.headerKey ? -1 : 0;
}

function emptyArchive(): V02Archive {
  return {
    links: NO_LINKS,
    here: (ref) => ref,
    was: () => [],
    of: () => [],
    with: (_kind, real) => [...real].sort((a, b) => b.at - a.at),
    listedBefore: () => false,
    dropped: 0,
  };
}
