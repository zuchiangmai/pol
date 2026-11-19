// What the city keeps from V0.2 in its authors' place, read as the records
// its authors would sign (packages/upgrade README.md; the host signs them):
//
//   v02/as     by the city, to the city; key: opaque (never read). Body:
//              { type, key, author, at, body, from, listed? }: the V0.3 type
//              and key the author's record would have, the author's V0.2
//              identity id (64 hex), the V0.2 time, exactly the body the
//              author's device would sign (it carries v02: { id, at, cut? }),
//              the V0.2 record ids it came from, and, for ev/event only,
//              whether V0.2 listed the event on the city's public calendar.
//   v02/link   by the city, to the city; key: a V0.2 identity id; body
//              { id, did }: the city has checked that this DID continues
//              the old identity (the person's own v02/from, whose statement
//              by the old key only the host can verify).
//
// An entry reads as an item of its kind (Item<T>), by the author's stand-in
// `did:v02:<id>` (people inside the body are written the same way), marked
// `archived`. It counts only when the city signed it. It goes away once its
// author signs the record again: a real record of the same type whose
// body's v02.id is the entry's, signed by the DID the city's v02/link names
// for the author (for site/card: any card of theirs at the same key). A ref to an entry that went away leads to the record that took its
// place (`here`); a stand-in leads to the DID it continues as (`links`).
//
// The app compartment cannot check the old key's statement inside a person's
// v02/from (V0.2's own signature rules, packages/upgrade), and a link taken
// by its shape could be claimed by anyone first. So only the city's word
// counts here: the host verifies each v02/from and signs a v02/link for the
// one that holds (the earliest, when two verify).

import type { HeldRecord } from "@pol/device";
import type { AppServices } from "../context.ts";
import type { Item, RecordType } from "../record.ts";

export const AS_TYPE = "v02/as";
export const LINK_TYPE = "v02/link";
const STAND_IN = "did:v02:";
const V02_ID = /^[0-9a-f]{64}$/;
/** The record types other records point at by ref, whose refs `here` follows. */
const REFERRED = ["ev/event", "arc/item", "tape/take"] as const;
/** Types whose entry gives way to any record its author signs at the same key, whether or not it says v02.id. */
const WHOLE_PATH = new Set(["site/card"]);
/** Types whose key is the ref of the record they speak of (kinds/events.ts). */
const KEYED_BY_REF = new Set(["ev/join", "ev/review", "ev/hosts", "ev/edit", "ev/trash"]);
/** Fields of a body that hold a ref, or a list of refs. */
const REF_FIELDS = new Set(["event", "item", "take"]);
const REF_LISTS = new Set(["from"]);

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

/** The links the city vouches for: for each old identity, the DID in the newest v02/link the city itself signed. */
export function linksOf(held: readonly HeldRecord[], city: string): V02Links {
  const best = new Map<string, { did: string; at: number; cid: string }>();
  for (const r of held) {
    const { header, body } = r;
    if (header.type !== LINK_TYPE || header.by !== city || header.to !== city) continue;
    if (!V02_ID.test(header.key) || body?.id !== header.key) continue;
    const did = body.did;
    if (typeof did !== "string" || !did.startsWith("did:") || isStandIn(did)) continue;
    const at = Number(header.at);
    const cid = r.cid.toString();
    const was = best.get(header.key);
    if (!was || at > was.at || (at === was.at && cid > was.cid)) best.set(header.key, { did, at, cid });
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

/** One city-signed entry, checked as far as its envelope goes. */
interface Entry {
  readonly cid: string;
  readonly type: string;
  readonly key: string;
  readonly author: string;
  readonly at: number;
  readonly body: Record<string, unknown>;
  readonly id: string;
  readonly listed: boolean | undefined;
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** The V0.2 record id a body says it was carried from (its v02.id); undefined for a body V0.3 made. */
export function v02IdOf(body: unknown): string | undefined {
  const v02 = isMap(body) ? body.v02 : undefined;
  return isMap(v02) && typeof v02.id === "string" && v02.id !== "" ? v02.id : undefined;
}

function entryOf(held: HeldRecord, city: string): Entry | undefined {
  const { header, body } = held;
  if (header.type !== AS_TYPE || header.by !== city || header.to !== city || !isMap(body)) return undefined;
  const { type, key, author, at, from, listed } = body;
  const inner = body.body;
  if (typeof type !== "string" || type === "" || typeof key !== "string" || key === "") return undefined;
  if (typeof author !== "string" || !V02_ID.test(author)) return undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || !isMap(inner)) return undefined;
  if (from !== undefined && !(Array.isArray(from) && from.every((x) => typeof x === "string"))) return undefined;
  const id = v02IdOf(inner);
  if (id === undefined) return undefined;
  if (type === "ev/event" ? typeof listed !== "boolean" : listed !== undefined && typeof listed !== "boolean") return undefined;
  return { cid: held.cid.toString(), type, key, author, at, body: inner, id, listed: typeof listed === "boolean" ? listed : undefined };
}

/** What the city keeps from V0.2, read once. */
export interface V02Archive {
  readonly links: V02Links;
  /** Where the record a ref names is now: the record its author signed again in its place, or where it was. */
  here(ref: string): string;
  /** Every entry of the kind, as items; one whose body does not fit the kind is dropped and counted. */
  of<T>(kind: RecordType<T>): Item<T>[];
  /** The real records and the entries of the kind their authors have not signed again, newest first. */
  with<T>(kind: RecordType<T>, real: readonly Item<T>[]): Item<T>[];
  /** Whether a real ev/event took the place of an entry V0.2 had listed on the city's calendar. */
  listedBefore(event: Pick<Item<unknown>, "by" | "body" | "archived">): boolean;
  /** How many entries did not read: a malformed envelope, or a body that does not fit its kind (of the kinds asked so far). */
  readonly dropped: number;
}

/** Points the refs inside an entry at where their records are now. */
function moveRefs(type: string, key: string, body: Record<string, unknown>, here: (ref: string) => string) {
  const out: Record<string, unknown> = { ...body };
  for (const [field, value] of Object.entries(body)) {
    if (REF_FIELDS.has(field) && typeof value === "string") out[field] = here(value);
    else if (REF_LISTS.has(field) && Array.isArray(value)) out[field] = value.map((x) => (typeof x === "string" ? here(x) : x));
  }
  return { key: KEYED_BY_REF.has(type) ? here(key) : key, body: out };
}

/**
 * Reads what the city keeps from V0.2 (city: the city's DID). `follow` names the types whose records others point
 * at, for `here` to follow (ev/event, arc/item and tape/take unless said); pass none when no ref will be asked about.
 */
export async function readV02(store: AppServices["store"], city: string, follow: readonly string[] = REFERRED): Promise<V02Archive> {
  if (city === "") return emptyArchive();
  const [held, vouched] = await Promise.all([
    store.query({ type: AS_TYPE, to: city, by: city }),
    store.query({ type: LINK_TYPE, to: city, by: city }),
  ]);
  const links = linksOf(vouched, city);
  let dropped = 0;
  const byType = new Map<string, Entry[]>();
  for (const h of held) {
    const e = entryOf(h, city);
    if (!e) {
      if (h.header.type === AS_TYPE && h.header.by === city) dropped++;
      continue;
    }
    byType.set(e.type, [...(byType.get(e.type) ?? []), e]);
  }

  // The entries whose authors signed them again, by type: the real record's DID, by V0.2 id.
  // A card is the person's whatever they wrote on it: any card of their own at the same key takes the old one's place.
  const again = (type: string, real: Iterable<{ by: string; body: unknown; key: string }>): Map<string, string> => {
    const out = new Map<string, string>();
    const entries = byType.get(type) ?? [];
    const wanted = new Map(entries.map((e) => [e.id, links.did(standIn(e.author))]));
    const byPath = new Map(entries.map((e) => [`${links.did(standIn(e.author))}~${e.key}`, e.id]));
    for (const r of real) {
      const id = WHOLE_PATH.has(type) ? byPath.get(`${r.by}~${r.key}`) : v02IdOf(r.body);
      if (id !== undefined && wanted.get(id) === r.by) out.set(id, `${r.by}~${r.key}`);
    }
    return out;
  };
  const moved = new Map<string, string>();
  const asked = follow.filter((type) => (byType.get(type)?.length ?? 0) > 0);
  const reals = await Promise.all(asked.map((type) => store.query({ type, to: city })));
  asked.forEach((type, i) => {
    const real = (reals[i] ?? []).map((h) => ({ by: h.header.by, key: h.header.key, body: h.body }));
    const signed = again(type, real);
    for (const e of byType.get(type) ?? []) {
      const now = signed.get(e.id);
      if (now !== undefined) moved.set(`${standIn(e.author)}~${e.key}`, now);
    }
  });
  const here = (ref: string): string => moved.get(ref) ?? ref;

  const parsed = new Map<string, Item<unknown>[]>();
  const of = <T>(kind: RecordType<T>): Item<T>[] => {
    const had = parsed.get(kind.type);
    if (had) return had as Item<T>[];
    const out: Item<T>[] = [];
    for (const e of byType.get(kind.type) ?? []) {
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
    }
    parsed.set(kind.type, out as Item<unknown>[]);
    return out;
  };
  const listedIds = new Map((byType.get("ev/event") ?? []).filter((e) => e.listed === true).map((e) => [e.id, e.author]));

  return {
    links,
    here,
    of,
    with<T>(kind: RecordType<T>, real: readonly Item<T>[]): Item<T>[] {
      const signed = again(
        kind.type,
        real.filter((r) => r.archived !== true),
      );
      const kept = of(kind).filter((e) => {
        const id = v02IdOf(e.body);
        return id === undefined || !signed.has(id);
      });
      return [...real, ...kept].sort((a, b) => b.at - a.at);
    },
    listedBefore(event) {
      if (event.archived === true) return false;
      const id = v02IdOf(event.body);
      const author = id === undefined ? undefined : listedIds.get(id);
      return author !== undefined && links.did(standIn(author)) === event.by;
    },
    get dropped() {
      return dropped;
    },
  };
}

function emptyArchive(): V02Archive {
  return {
    links: NO_LINKS,
    here: (ref) => ref,
    of: () => [],
    with: (_kind, real) => [...real].sort((a, b) => b.at - a.at),
    listedBefore: () => false,
    dropped: 0,
  };
}
