// Pure projection unit for 花园 (garden): folds site/card, every version of
// site/index and site/page, garden/name, and the city's V0.2 readings of
// site/* into each person's garden, order-invariant.

import {
  draftMap,
  EMPTY_PATHS,
  entriesOf,
  type FoldDraft,
  type HeldRecord,
  type Item,
  latest,
  Names,
  type Paths,
  parseHeld,
  retractPath,
  retractRecordsAtPath,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";
import { type CardRecord, Cards, Indexes, type IndexRecord, type PageRecord, Pages } from "./records.ts";

export interface Person {
  readonly card: Item<CardRecord> | undefined;
  /** Every version of the site/index, oldest first. */
  readonly indexes: Item<IndexRecord>[];
  /** Every version of every page, by key. */
  readonly pages: Map<string, Item<PageRecord>[]>;
}

export interface GardenState {
  /** The latest record of each path: cards, names, V0.2 readings and links. */
  readonly latest: Paths<HeldRecord>;
  /** Every version of site/index and site/page, by CID. */
  readonly versions: ReadonlyMap<string, HeldRecord>;
}

export interface GardenSlice {
  readonly people: ReadonlyMap<string, Person>;
  /** The newest name each person took, as this device holds their garden/name records. */
  readonly names: ReadonlyMap<string, string>;
  /** Every listed file's and avatar's media type, by CID, in the order they are named. */
  readonly types: readonly (readonly [string, string])[];
  /** Every listed file's and avatar's blob reference, by CID. */
  readonly blobs: readonly (readonly [string, BlobRef])[];
  /** The files each person's site and card name, by their DID. */
  readonly filesOf: ReadonlyMap<string, ReadonlySet<string>>;
}

const EMPTY_STATE: GardenState = { latest: EMPTY_PATHS, versions: new Map() };

function isRelevant(city: string, record: HeldRecord): boolean {
  const { to, type, by } = record.header;
  if (to !== city) return false;
  if (type.startsWith("site/") || type.startsWith("garden/")) return true;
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

/** Pure order-invariant fold unit for the city's gardens. */
export function gardenUnit(city: string): Unit<GardenState, GardenSlice> {
  return {
    key: "garden.records",
    reads: [
      { to: city, type: "site/*", all: true },
      { to: city, type: "garden/*" },
      { to: city, by: city, type: "v02/link" },
    ],
    version: 1,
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
      // What the city keeps from V0.2 in its authors' place (packages/upgrade): a site and a card each author had, read
      // as theirs until they sign it again, under the DID that continues them (or their stand-in, until they upgrade).
      const v02 = v02FromHeld(held, city);
      const cards = v02
        .with(
          Cards,
          parseHeld(held, Cards, city).filter((c) => c.key === "card"),
        )
        .filter((c) => c.key === "card");
      const indexes = v02
        .with(
          Indexes,
          parseHeld(every, Indexes, city).filter((i) => i.key === "site"),
        )
        .filter((i) => i.key === "site");
      const pages = v02.with(Pages, parseHeld(every, Pages, city));

      type Building = { card: Item<CardRecord> | undefined; indexes: Item<IndexRecord>[]; pages: Map<string, Item<PageRecord>[]> };
      const people = new Map<string, Building>();
      const of = (signer: string): Building => {
        const did = v02.links.did(signer);
        const had = people.get(did);
        if (had) return had;
        const made: Building = { card: undefined, indexes: [], pages: new Map() };
        people.set(did, made);
        return made;
      };
      // A card or a page is read only under the DID that signed it: there is no office here.
      for (const c of cards) if (of(c.by).card === undefined) of(c.by).card = c;
      const oldest = <T extends Item<unknown>>(a: T, b: T): number => a.at - b.at;
      for (const i of [...indexes].sort(oldest)) of(i.by).indexes.push(i);
      for (const p of [...pages].sort(oldest)) {
        const person = of(p.by);
        person.pages.set(p.key, [...(person.pages.get(p.key) ?? []), p]);
      }

      // Taking a name lets the one before go (packages/garden host.ts): the newest is the person's name.
      // V0.2 names kept by the city apply until the person takes one in V0.3 (v02.with).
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
      // V0.2 stand-in identities without a chosen name still resolve at /@<first 16 hex digits> (packages/garden host.ts).
      for (const did of people.keys()) {
        if (!names.has(did) && /^did:v02:[0-9a-f]{64}$/.test(did)) {
          names.set(did, did.slice(8, 24));
        }
      }

      // What every listed file and avatar is, and whose they are.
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
      return { people, names, types, blobs, filesOf };
    },
  };
}
