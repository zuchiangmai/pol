import {
  type ArchiveMaterialItem,
  type ArchiveMaterialsFolded,
  archiveMaterialsUnit,
  type CityView,
  type CreatorCatalogueResolveOptions,
  calendarFromHeld,
  creatorCatalogueUnit,
  draftMap,
  EMPTY_PATHS,
  entriesOf,
  eventHeldUnit,
  type FoldDraft,
  type GardenSiteRouteInfo,
  type HeldRecord,
  handlesOf,
  heldInCidOrder,
  type Item,
  inspectGardenSiteRoutes,
  latest,
  type PathEntry,
  type Paths,
  parseHeld,
  resolveCityDid,
  retractPath,
  retractRecordsAtPath,
  revokedAtOf,
  SEAT_STEP_TYPES,
  type SeatOffice,
  type Seats,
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
  readonly indexes: Item<IndexRecord>[];
  readonly pages: Map<string, Item<PageRecord>[]>;
  readonly curations: Map<string, Item<CurationRecord>>;
}

interface GardenState {
  readonly latest: Paths<HeldRecord>;
  readonly versions: ReadonlyMap<string, HeldRecord>;
}

export interface GardenSlice {
  readonly people: ReadonlyMap<string, Person>;
  readonly names: ReadonlyMap<string, string>;
  readonly seats: Seats;
  readonly featuredRecords: readonly Item<FeaturedRecord>[];
  readonly types: readonly (readonly [string, string])[];
  readonly blobs: readonly (readonly [string, BlobRef])[];
  readonly filesOf: ReadonlyMap<string, ReadonlySet<string>>;
}

const EMPTY_STATE: GardenState = { latest: EMPTY_PATHS, versions: new Map() };

function isRelevant(city: string, record: HeldRecord): boolean {
  const { to, type, by } = record.header;
  if (to !== city) return false;
  if (type.startsWith("site/") || type.startsWith("garden/") || type === INVITE_TYPE || type.startsWith("seat/")) return true;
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

interface GardenHeld {
  readonly held: readonly HeldRecord[];
  readonly every: readonly HeldRecord[];
}

export function gardenUnit(city: string): Unit<GardenState, GardenHeld> {
  return {
    key: "garden.records",
    reads: [
      { to: city, type: "site/*", all: true },
      { to: city, type: "garden/*" },
      { to: city, by: city, type: "v02/link" },
      { to: city, type: INVITE_TYPE },
      ...SEAT_STEP_TYPES.map((type) => ({ to: city, type })),
    ],
    version: 4,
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
    view(state): GardenHeld {
      const held = entriesOf(state.latest)
        .map((e) => e.value)
        .sort(byAtCid);
      const every = [...state.versions.values()].sort(byAtCid);
      return { held, every };
    },
  };
}

export function gardenSlice({ held, every }: GardenHeld, city: string, office: SeatOffice): GardenSlice {
  const v02 = v02FromHeld(held, city);
  const seats = seatsOf(held, city, office);
  const revoked = revokedAtOf(held, city, office);
  const seated = (by: string): boolean => seatOfDid(by) !== undefined;
  const active = <T>(item: Item<T>): boolean => {
    if (seated(item.by)) return true;
    const rev = Math.max(revoked.get(seats.did(v02.links.did(item.by))) ?? -1, revoked.get(item.by) ?? -1);
    return rev < 0 || item.at > rev;
  };
  const cards = v02
    .with(
      Cards,
      seats.with(parseHeld(held, Cards, city)).filter((c) => c.key === "card"),
    )
    .filter((c) => c.key === "card" && active(c));
  const indexes = v02
    .with(
      Indexes,
      seats.with(parseHeld(every, Indexes, city)).filter((i) => i.key === "site"),
    )
    .filter((i) => i.key === "site" && active(i));
  const pages = v02.with(Pages, seats.with(parseHeld(every, Pages, city))).filter(active);
  const curations = parseHeld(held, Curations, city).filter(active);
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
  const ownFirst = <T extends Item<unknown>>(a: T, b: T): number => Number(seated(a.by)) - Number(seated(b.by));
  const newestSeated = <T extends Item<unknown>>(a: T, b: T): number => (seated(a.by) && seated(b.by) ? b.at - a.at : 0);
  for (const c of [...cards].sort((a, b) => ownFirst(a, b) || newestSeated(a, b))) if (of(c.by).card === undefined) of(c.by).card = c;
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

  const names = handlesOf(held, city, seats, office);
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
  return { people, names, seats, featuredRecords, types, blobs, filesOf };
}

export function gardenSiteRouteOf(slice: GardenSlice, did: string): GardenSiteRouteInfo | undefined {
  const person = slice.people.get(did);
  const handle = slice.names.get(did);
  if (!person && !handle) return undefined;
  const latestIndex = person?.indexes.at(-1)?.body;
  const pages = person
    ? [...person.pages.entries()].map(([key, versions]) => ({
        key,
        slug: versions.at(-1)?.body.slug,
      }))
    : undefined;
  return inspectGardenSiteRoutes({
    did,
    handle,
    index: latestIndex,
    pages,
  });
}

export function gardenEventsUnit(city: string): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  return eventHeldUnit(city, "garden.events");
}

export function gardenCreditsUnit(city: string) {
  const unit = creatorCatalogueUnit(city, "garden.credits");
  const materials = archiveMaterialsUnit(city, "garden.credits");
  return {
    ...unit,
    view(state: Paths<HeldRecord>) {
      const folded = unit.view(state);
      const confirmedState = (): Paths<HeldRecord> => {
        let confirmed: Map<string, PathEntry<HeldRecord>> | undefined;
        for (const [key, row] of state) {
          if (!row.pending) continue;
          confirmed ??= new Map(state);
          confirmed.delete(key);
        }
        return confirmed ?? state;
      };
      return {
        ...folded,
        publicIndex(view: CityView, options?: CreatorCatalogueResolveOptions) {
          const clean = confirmedState();
          const publicRecords = clean === state ? folded : unit.view(clean);
          return publicRecords.resolve({ ...view, me: undefined, resident: false, roles: [] }, options);
        },
        publicMaterials(view: CityView): {
          readonly materials: readonly ArchiveMaterialItem[];
          readonly resolveSubject: (did: string) => string;
        } {
          if (view.did !== city) {
            return { materials: [], resolveSubject: (did) => did };
          }
          const clean = confirmedState();
          const held = heldInCidOrder(clean);
          const v02 = v02FromHeld(held, city);
          const publicView: CityView = { ...view, me: undefined, resident: false, roles: [] };
          const happenings = calendarFromHeld(held, publicView, v02);
          const { archiveMaterials } = materials.view(clean).resolve(publicView, { ready: true, happenings }, { publicOnly: true });
          const resolveSubject = (did: string) => resolveCityDid(publicView, v02.links.did(did));
          return { materials: archiveMaterials, resolveSubject };
        },
      };
    },
  };
}

export function gardenMaterialsUnit(city: string): Unit<Paths<HeldRecord>, ArchiveMaterialsFolded> {
  return archiveMaterialsUnit(city, "garden.materials");
}
