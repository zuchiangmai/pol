// Pure projection unit for 广场 (plaza): folds ev/*, arc/* (including V0.2
// `arc/file` and `arc/deck` readings with event ref continuation), tape/*
// recordings, site/*, garden/name, pol/city, plaza/show, and sola/auto into an
// order-invariant record slice.

import {
  archiveFromHeld,
  blobSchema,
  type CityView,
  calendarFromHeld,
  EMPTY_PATHS,
  entriesOf,
  type FileMaterial,
  FileMaterials,
  type Happening,
  type HeldRecord,
  Hidden,
  type Infer,
  type Item,
  latest,
  Marks,
  type Material,
  Names,
  type Paths,
  parseHeld,
  type RecordType,
  record,
  ref,
  type Schema,
  s,
  type Take,
  Takes,
  type Unit,
  type V02Archive,
  type V02Links,
  v02FromHeld,
} from "@pol/app-kit";
import type { ShowChoice } from "./index.ts";
import type { ResidentAvatar } from "./model.ts";

export const CITY_CARD_TYPE = "pol/city";
export const CITY_CARD_KEY = "card";

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

const AvatarField: Schema<ResidentAvatar> = {
  is: (x): x is ResidentAvatar => {
    if (!isObj(x)) return false;
    if (x.kind === "art") return typeof x.style === "string" && typeof x.seed === "string";
    if (x.kind === "file") return typeof x.cid === "string" && typeof x.mime === "string";
    return false;
  },
};

type CardAvatarRaw =
  | { readonly style: string; readonly seed: string }
  | { readonly file: { readonly hash: string; readonly mime: string; readonly size: number; readonly blob?: unknown } };

const CardAvatarSchema: Schema<CardAvatarRaw> = {
  is: (x): x is CardAvatarRaw => {
    if (!isObj(x)) return false;
    if (typeof x.style === "string" && typeof x.seed === "string") return /^[A-Za-z0-9]{1,32}$/.test(x.seed);
    const f = x.file;
    return (
      isObj(f) &&
      typeof f.hash === "string" &&
      typeof f.mime === "string" &&
      typeof f.size === "number" &&
      (f.blob === undefined || blobSchema.is(f.blob))
    );
  },
};

const PlazaCardBody = s.object({
  name: s.text(40),
  bio: s.string(400),
  direction: s.optional(s.string(200)),
  avatar: s.optional(CardAvatarSchema),
});
export type PlazaCard = Infer<typeof PlazaCardBody>;
export const PlazaCards = record("site/card", PlazaCardBody);

const PlazaIndexBody = s.object({
  kind: s.optional(s.oneOf("garden", "static")),
  root: s.optional(s.string(16)),
  off: s.optional(s.boolean()),
});
export type PlazaIndex = Infer<typeof PlazaIndexBody>;
export const PlazaIndexes = record("site/index", PlazaIndexBody);

const PlazaPageBody = s.object({
  title: s.text(120),
  text: s.string(20_000),
  home: s.optional(s.boolean()),
});
export type PlazaSitePage = Infer<typeof PlazaPageBody>;
export const PlazaPages = record("site/page", PlazaPageBody);

export function toResidentAvatar(raw: CardAvatarRaw | undefined): ResidentAvatar | undefined {
  if (!raw) return undefined;
  if ("style" in raw) return { kind: "art", style: raw.style, seed: raw.seed };
  const resolved: ResidentAvatar = { kind: "file", cid: raw.file.hash, mime: raw.file.mime };
  return AvatarField.is(resolved) ? resolved : undefined;
}

const DeckCoverBody = s.object({
  cid: s.text(200),
  type: s.text(120),
  size: s.int(),
  w: s.int(),
  h: s.int(),
  blob: s.optional(blobSchema),
});

const DeckBody = s.object({
  title: s.text(120),
  pages: s.int(),
  cover: s.optional(DeckCoverBody),
  event: s.optional(s.text(600)),
  private: s.optional(s.boolean()),
});
export type DeckMaterial = Infer<typeof DeckBody>;
export const DeckMaterials = record("arc/deck", DeckBody);

function filterVisibleArc<T extends { readonly event?: string | undefined; readonly private?: boolean | undefined }>(
  merged: readonly Item<T>[],
  hidden: readonly Item<object>[],
  marks: readonly Item<{ readonly to: "open" | "hide" | "drop" | "mine" }>[],
  city: CityView,
  v02: V02Archive,
): Item<T>[] {
  const mapped = merged.map((f): Item<T> => {
    const was = f.body.event;
    const event = was === undefined ? was : v02.here(was);
    return event === undefined || event === was ? f : { ...f, body: { ...f.body, event } };
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(mapped.map((f) => [ref(f.by, f.key), f.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    if (authors.get(mark.key) === mark.by || (coordinators.has(mark.by) && mark.body.to !== "mine")) gone.add(mark.key);
  }
  return mapped.filter((f) => f.body.private !== true && !gone.has(ref(f.by, f.key)));
}

/**
 * Visible `arc/file` entries including V0.2 city-signed readings (`v02.with`),
 * with `event` refs mapped through `v02.here` so photos attached to V0.2 events
 * follow re-signed or Social Layer re-imported V0.3 events.
 */
export function filesWithV02(held: readonly HeldRecord[], city: CityView, v02: V02Archive): Item<FileMaterial>[] {
  const real = parseHeld(held, FileMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  return filterVisibleArc(v02.with(FileMaterials, real), hidden, marks, city, v02);
}

/** Visible `arc/deck` slide decks (such as speaker presentations with covers) including V0.2 readings. */
export function decksWithV02(held: readonly HeldRecord[], city: CityView, v02: V02Archive): Item<DeckMaterial>[] {
  const real = parseHeld(held, DeckMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  return filterVisibleArc(v02.with(DeckMaterials, real), hidden, marks, city, v02);
}

/** Visible `tape/take` recordings from city residents and V0.2 readings, with `event` refs mapped through `v02.here`. */
export function takesWithV02(held: readonly HeldRecord[], city: CityView, v02: V02Archive): Take[] {
  const residents = new Set(city.residents);
  const real = parseHeld(held, Takes, city.did).filter((t) => residents.has(v02.links.did(t.by)));
  return v02.with(Takes, real).map((t): Take => {
    const event = v02.here(t.body.event);
    return event === t.body.event ? t : { ...t, body: { ...t.body, event } };
  });
}

export interface PlazaSlice {
  readonly cityName: string | undefined;
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly archive: (city: CityView) => readonly Item<Material>[];
  readonly files: (city: CityView) => readonly Item<FileMaterial>[];
  readonly decks: (city: CityView) => readonly Item<DeckMaterial>[];
  readonly takes: (city: CityView) => readonly Take[];
  readonly shows: readonly Item<ShowChoice>[];
  readonly cards: readonly Item<PlazaCard>[];
  readonly indexes: readonly Item<PlazaIndex>[];
  readonly pages: readonly Item<PlazaSitePage>[];
  readonly names: ReadonlyMap<string, string>;
  readonly links: V02Links;
}

const RELEVANT = new Set(["plaza/show", "sola/auto", "v02/link", "garden/name", CITY_CARD_TYPE]);

function isRelevant(type: string): boolean {
  return RELEVANT.has(type) || type.startsWith("ev/") || type.startsWith("arc/") || type.startsWith("tape/") || type.startsWith("site/");
}

/** Pure order-invariant fold unit for plaza's city records. */
export function plazaUnit(city: string, Shows: RecordType<ShowChoice>): Unit<Paths<HeldRecord>, PlazaSlice> {
  return {
    key: "plaza.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "arc/*" },
      { to: city, type: "tape/*" },
      { to: city, type: "plaza/show" },
      { to: city, type: "sola/auto" },
      { to: city, type: "site/*" },
      { to: city, type: "garden/name" },
      { to: city, by: city, type: CITY_CARD_TYPE },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "arc/*" },
      { to: city, by: city, type: "tape/*" },
      { to: city, by: city, type: "site/*" },
      { to: city, by: city, type: "garden/name" },
    ],
    version: 6,
    init: () => EMPTY_PATHS,
    apply(state, rec) {
      if (rec.header.to !== city || !isRelevant(rec.header.type)) return state;
      return latest(state, rec, (r) => r);
    },
    view(state): PlazaSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const shows = parseHeld(all, Shows, city);
      const cards = v02
        .with(
          PlazaCards,
          parseHeld(all, PlazaCards, city).filter((c) => c.key === "card"),
        )
        .filter((c) => c.key === "card");
      const indexes = v02
        .with(
          PlazaIndexes,
          parseHeld(all, PlazaIndexes, city).filter((i) => i.key === "site"),
        )
        .filter((i) => i.key === "site");
      const pages = v02.with(PlazaPages, parseHeld(all, PlazaPages, city));

      const names = new Map<string, string>();
      const namedAt = new Map<string, number>();
      for (const n of v02.with(Names, parseHeld(all, Names, city))) {
        const did = v02.links.did(n.by);
        const had = namedAt.get(did);
        if (had !== undefined && had >= n.at) continue;
        namedAt.set(did, n.at);
        names.set(did, n.key);
      }
      for (const item of [...cards, ...indexes]) {
        const did = v02.links.did(item.by);
        if (!names.has(did) && /^did:v02:[0-9a-f]{64}$/.test(did)) {
          names.set(did, did.slice(8, 24));
        }
      }

      const cityRec = all.find((r) => r.header.by === city && r.header.type === CITY_CARD_TYPE && r.header.key === CITY_CARD_KEY);
      const rawCityName = cityRec?.body?.name;
      const cityName = typeof rawCityName === "string" && rawCityName.trim() !== "" ? rawCityName.trim() : undefined;

      return {
        cityName,
        calendar: (view) => calendarFromHeld(all, view, v02),
        archive: (view) => archiveFromHeld(all, view, v02),
        files: (view) => filesWithV02(all, view, v02),
        decks: (view) => decksWithV02(all, view, v02),
        takes: (view) => takesWithV02(all, view, v02),
        shows,
        cards,
        indexes,
        pages,
        names,
        links: v02.links,
      };
    },
  };
}
