import {
  type ArchiveMaterialsFolded,
  archiveMaterialsUnit,
  draftMap,
  EMPTY_PATHS,
  entriesOf,
  eventHeldUnit,
  type FoldDraft,
  type HeldRecord,
  type Item,
  latest,
  Names,
  type Paths,
  parseHeld,
  retractPath,
  retractRecordsAtPath,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatOfDid,
  seatsOf,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { type BlobRef, INVITE_TYPE } from "@pol/zu";
import {
  type CardRecord,
  Cards,
  type CurationRecord,
  Curations,
  Featured,
  type FeaturedRecord,
  Indexes,
  type IndexRecord,
  type PageRecord,
  Pages,
} from "./records.ts";

export interface Person {
  readonly card: Item<CardRecord> | undefined;
  /** Every version of the site/index, oldest first. */
  readonly indexes: Item<IndexRecord>[];
  /** Every version of every page, by key. */
  readonly pages: Map<string, Item<PageRecord>[]>;
  /** Latest personal curations by key. */
  readonly curations: Map<string, Item<CurationRecord>>;
}

interface GardenState {
  readonly latest: Paths<HeldRecord>;
  readonly versions: ReadonlyMap<string, HeldRecord>;
}

interface GardenSlice {
  readonly people: ReadonlyMap<string, Person>;
  readonly names: ReadonlyMap<string, string>;
  readonly featuredRecords: readonly Item<FeaturedRecord>[];
  readonly types: readonly (readonly [string, string])[];
  readonly blobs: readonly (readonly [string, BlobRef])[];
  readonly filesOf: ReadonlyMap<string, ReadonlySet<string>>;
}

const EMPTY_STATE: GardenState = { latest: EMPTY_PATHS, versions: new Map() };

function isRelevant(city: string, record: HeldRecord): boolean {
  const { to, type, by } = record.header;
  if (to !== city) return false;
  if (type.startsWith("site/") || type.startsWith("garden/") || type === INVITE_TYPE || type === SEAT_CLAIM_TYPE) return true;
  return type === "v02/link" && by === city;
}

function isVersioned(type: string): boolean {
  return type === Indexes.type || type === Pages.type;
}

function addVersion(map: ReadonlyMap<string, HeldRecord>, record: HeldRecord, draft?: FoldDraft): ReadonlyMap<string, HeldRecord> {
  const key = record.cid.toString();
  const prev = map.get(key);
  if (prev !== undefined && prev.pending === record.pending && prev.body === record.body) return map;
  const next = draftMap(map, draft);
  next.set(key, record);
  return next;
}

const byAtCid = (a: HeldRecord, b: HeldRecord): number => Number(a.header.at) - Number(b.header.at) || a.cid.compare(b.cid);

/** Pure order-invariant fold unit for the city's gardens, curations, and featured records. */
export function gardenUnit(city: string): Unit<GardenState, GardenSlice> {
  return {
    key: "garden.records",
    reads: [
      { to: city, type: "site/*", all: true },
      { to: city, type: "garden/*" },
      { to: city, by: city, type: "v02/link" },
      { to: city, type: INVITE_TYPE },
      { to: city, type: SEAT_CLAIM_TYPE },
    ],
    version: 3,
    init: () => EMPTY_STATE,
    apply(state, record, draft) {
      if (!isRelevant(city, record)) return state;
      const nextLatest = latest(state.latest, record, (r) => r, draft);
      const nextVersions = isVersioned(record.header.type) ? addVersion(state.versions, record, draft) : state.versions;
      if (nextLatest === state.latest && nextVersions === state.versions) return state;
      return { latest: nextLatest, versions: nextVersions };
    },
    retract(state, path, draft) {
      const nextLatest = retractPath(state.latest, path, draft);
      const nextVersions = isVersioned(path.type) ? retractRecordsAtPath(state.versions, path, draft) : state.versions;
      if (nextLatest === state.latest && nextVersions === state.versions) return state;
      return { latest: nextLatest, versions: nextVersions };
    },
    view(state): GardenSlice {
      const held = entriesOf(state.latest)
        .map((e) => e.value)
        .sort(byAtCid);
      const every = [...state.versions.values()].sort(byAtCid);
      const v02 = v02FromHeld(held, city);
      const seats = seatsOf(held, city);
      const cards = v02
        .with(
          Cards,
          seats.with(parseHeld(held, Cards, city)).filter((c) => c.key === "card"),
        )
        .filter((c) => c.key === "card");
      const indexes = v02
        .with(
          Indexes,
          seats.with(parseHeld(every, Indexes, city)).filter((i) => i.key === "site"),
        )
        .filter((i) => i.key === "site");
      const pages = v02.with(Pages, seats.with(parseHeld(every, Pages, city)));
      const curations = parseHeld(held, Curations, city);
      const featuredRecords = parseHeld(held, Featured, city).filter((f) => f.key === "_config");

      type Building = {
        card: Item<CardRecord> | undefined;
        indexes: Item<IndexRecord>[];
        pages: Map<string, Item<PageRecord>[]>;
        curations: Map<string, Item<CurationRecord>>;
      };
      const people = new Map<string, Building>();
      const of = (signer: string): Building => {
        const did = seats.did(v02.links.did(signer));
        const had = people.get(did);
        if (had) return had;
        const made: Building = { card: undefined, indexes: [], pages: new Map(), curations: new Map() };
        people.set(did, made);
        return made;
      };
      const seated = (by: string): boolean => seatOfDid(by) !== undefined;
      const ownFirst = <T extends Item<unknown>>(a: T, b: T): number => Number(seated(a.by)) - Number(seated(b.by));
      for (const c of [...cards].sort(ownFirst)) if (of(c.by).card === undefined) of(c.by).card = c;
      const oldest = <T extends Item<unknown>>(a: T, b: T): number => a.at - b.at;
      const ownSite = new Set(indexes.filter((i) => !seated(i.by)).map((i) => seats.did(v02.links.did(i.by))));
      const counts = (by: string): boolean => !seated(by) || !ownSite.has(seats.did(by));
      for (const i of [...indexes].sort(oldest)) if (counts(i.by)) of(i.by).indexes.push(i);
      for (const p of [...pages].sort(oldest)) {
        if (!counts(p.by)) continue;
        const person = of(p.by);
        person.pages.set(p.key, [...(person.pages.get(p.key) ?? []), p]);
      }
      for (const cur of [...curations].sort(oldest)) {
        of(cur.by).curations.set(cur.key, cur);
      }

      const names = new Map<string, string>();
      const namedAt = new Map<string, number>();
      const allNames = v02.with(Names, parseHeld(held, Names, city));
      for (const n of allNames) {
        const did = v02.links.did(n.by);
        const had = namedAt.get(did);
        if (had !== undefined && had >= n.at) continue;
        namedAt.set(did, n.at);
        names.set(did, n.key);
      }
      for (const seat of seats.list) {
        const did = seats.did(seatDid(seat.cid));
        if (!names.has(did) && ![...names.values()].includes(seat.name)) names.set(did, seat.name);
      }
      for (const did of people.keys()) {
        if (!names.has(did) && /^did:v02:[0-9a-f]{64}$/.test(did)) {
          names.set(did, did.slice(8, 24));
        }
      }

      const types: [string, string][] = [];
      const blobs: [string, BlobRef][] = [];
      const filesOf = new Map<string, Set<string>>();
      const note = (ref: unknown, owner: string): void => {
        if (ref === null || typeof ref !== "object") return;
        const f = ref as { hash?: unknown; mime?: unknown; blob?: unknown };
        if (typeof f.hash !== "string") return;
        if (typeof f.mime === "string") types.push([f.hash, f.mime]);
        if (f.blob !== undefined && typeof f.blob === "object") blobs.push([f.hash, f.blob as BlobRef]);
        const set = filesOf.get(owner) ?? new Set<string>();
        set.add(f.hash);
        filesOf.set(owner, set);
      };
      for (const [did, person] of people) {
        for (const i of person.indexes) for (const ref of Object.values(i.body.files ?? {})) note(ref, did);
        const avatar = person.card?.body.avatar;
        if (avatar && "file" in avatar) note(avatar.file, did);
      }
      return { people, names, featuredRecords, types, blobs, filesOf };
    },
  };
}

/** Pure order-invariant fold unit of city event records (`ev/*`) for Garden Studio hosted-event projection. */
export function gardenEventsUnit(city: string): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  return eventHeldUnit(city, "garden.events");
}

/** Pure order-invariant fold unit of public and private Archive materials (`arc/*`, `tape/take`) for Garden Studio. */
export function gardenMaterialsUnit(city: string): Unit<Paths<HeldRecord>, ArchiveMaterialsFolded> {
  return archiveMaterialsUnit(city, "garden.materials");
}
