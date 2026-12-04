import {
  archiveFromHeld,
  blobSchema,
  type CityView,
  calendarFromHeld,
  compareCid,
  EMPTY_PATHS,
  entriesOf,
  type FileMaterial,
  FileMaterials,
  formatLiveReportSummary,
  type Happening,
  type HeldRecord,
  Hidden,
  type Infer,
  type Item,
  LiveReports,
  latest,
  liveReportArchiveKey,
  Marks,
  type Material,
  Names,
  type Paths,
  parseHeld,
  type RecordType,
  record,
  ref,
  retractPath,
  type Schema,
  s,
  type Take,
  Takes,
  type Unit,
  type V02Archive,
  type V02Links,
  v02FromHeld,
} from "@pol/app-kit";
import type { ResidentAvatar } from "./model.ts";
import type { ShowChoice } from "./records.ts";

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
  name: s.string(40),
  bio: s.string(400),
  direction: s.optional(s.string(200)),
  avatar: s.optional(CardAvatarSchema),
});
export type PlazaCard = Infer<typeof PlazaCardBody>;
const PlazaCards = record("site/card", PlazaCardBody);

const PlazaIndexBody = s.object({
  kind: s.optional(s.oneOf("garden", "static")),
  root: s.optional(s.string(16)),
  off: s.optional(s.boolean()),
});
export type PlazaIndex = Infer<typeof PlazaIndexBody>;
const PlazaIndexes = record("site/index", PlazaIndexBody);

const PlazaPageBody = s.object({
  title: s.text(120),
  text: s.string(20_000),
  home: s.optional(s.boolean()),
});
export type PlazaSitePage = Infer<typeof PlazaPageBody>;
const PlazaPages = record("site/page", PlazaPageBody);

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
const DeckMaterials = record("arc/deck", DeckBody);

const ConnectBody = s.object({
  chan: s.string(600),
  to: s.string(600),
  off: s.optional(s.boolean()),
});
type PlazaConnect = Infer<typeof ConnectBody>;
const PlazaConnects = record("arc/connect", ConnectBody);

const ArcEditBody = s.object({
  title: s.optional(s.string(120)),
  body: s.optional(s.string(20_000)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
});
type PlazaArcEdit = Infer<typeof ArcEditBody>;
const PlazaArcEdits = record("arc/edit", ArcEditBody);

function connectedEventsMap(connects: readonly Item<PlazaConnect>[], v02: V02Archive): Map<string, string> {
  const active = new Map<string, { readonly chan: string; readonly to: string; readonly at: number }>();
  const chronological = [...connects].sort((a, b) => a.at - b.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));
  for (const c of chronological) {
    const chan = v02.here(c.body.chan);
    const to = v02.here(c.body.to);
    const k = `${chan}|${to}`;
    if (c.body.off === true) active.delete(k);
    else active.set(k, { chan, to, at: c.at });
  }
  const byTarget = new Map<string, { readonly chan: string; readonly at: number }>();
  for (const conn of active.values()) {
    const had = byTarget.get(conn.to);
    if (!had || conn.at >= had.at) byTarget.set(conn.to, { chan: conn.chan, at: conn.at });
  }
  const out = new Map<string, string>();
  for (const [to, { chan }] of byTarget) out.set(to, chan);
  return out;
}

function newestEditsMap(edits: readonly Item<PlazaArcEdit>[], v02: V02Archive): Map<string, Item<PlazaArcEdit>> {
  const out = new Map<string, Item<PlazaArcEdit>>();
  for (const ed of [...edits].sort((a, b) => b.at - a.at)) {
    const k = v02.here(ed.key);
    if (!out.has(k)) out.set(k, ed);
  }
  return out;
}

function filterVisibleArc<T extends { readonly event?: string | undefined; readonly private?: boolean | undefined }>(
  merged: readonly Item<T>[],
  hidden: readonly Item<object>[],
  marks: readonly Item<{ readonly to: "open" | "hide" | "drop" | "mine" }>[],
  city: CityView,
  v02: V02Archive,
  connectedEvents?: ReadonlyMap<string, string>,
): Item<T>[] {
  const mapped = merged.map((f): Item<T> => {
    const itemRef = ref(f.by, f.key);
    const was = f.body.event;
    const event = was !== undefined ? v02.here(was) : connectedEvents?.get(itemRef);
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
  return mapped.filter((f) => f.archived === true || (f.body.private !== true && !gone.has(ref(f.by, f.key))));
}

function filesWithV02(
  held: readonly HeldRecord[],
  city: CityView,
  v02: V02Archive,
  connectedEvents?: ReadonlyMap<string, string>,
  edits?: ReadonlyMap<string, Item<PlazaArcEdit>>,
): Item<FileMaterial>[] {
  const real = parseHeld(held, FileMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  return filterVisibleArc(v02.with(FileMaterials, real), hidden, marks, city, v02, connectedEvents).map((f) => {
    const ed = edits?.get(ref(f.by, f.key));
    if (!ed || v02.links.did(ed.by) !== v02.links.did(f.by)) return f;
    const title = ed.body.title !== undefined && ed.body.title.trim() !== "" ? ed.body.title : f.body.title;
    const about = ed.body.body !== undefined ? ed.body.body : f.body.about;
    return title === f.body.title && about === f.body.about
      ? f
      : { ...f, body: { ...f.body, title, ...(about !== undefined ? { about } : {}) } };
  });
}

function decksWithV02(
  held: readonly HeldRecord[],
  city: CityView,
  v02: V02Archive,
  connectedEvents?: ReadonlyMap<string, string>,
): Item<DeckMaterial>[] {
  const real = parseHeld(held, DeckMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  return filterVisibleArc(v02.with(DeckMaterials, real), hidden, marks, city, v02, connectedEvents);
}

function itemsWithConnectsAndEdits(
  held: readonly HeldRecord[],
  city: CityView,
  v02: V02Archive,
  connectedEvents: ReadonlyMap<string, string>,
  edits: ReadonlyMap<string, Item<PlazaArcEdit>>,
): Item<Material>[] {
  const cal = calendarFromHeld(held, city, v02);
  const calByRef = new Map(cal.map((e) => [e.ref, e]));
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const rawReports = parseHeld(held, LiveReports, city.did);
  const sortedReports = [...rawReports].sort((a, b) => b.body.archivedAt - a.body.archivedAt || b.at - a.at || compareCid(b.cid, a.cid));
  const latestByEvent = new Map<string, (typeof rawReports)[number]>();
  for (const rep of sortedReports) {
    const evRef = v02.here(rep.body.event);
    if (!evRef || latestByEvent.has(evRef)) continue;
    const ev = calByRef.get(evRef);
    if (!ev) continue;
    const mods = new Set<string>([...(ev.hosts ?? [ev.host]), ...(ev.body.mods ?? []), ...inOffice]);
    if (!mods.has(rep.by)) continue;
    latestByEvent.set(evRef, rep);
  }

  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const reportAuthors = new Map<string, string>();
  for (const rep of latestByEvent.values()) {
    reportAuthors.set(ref(rep.by, liveReportArchiveKey(rep.key)), rep.by);
  }
  for (const m of marks) {
    if (m.body.to === "open") continue;
    if (reportAuthors.get(m.key) === m.by || (coordinators.has(m.by) && m.body.to !== "mine")) gone.add(m.key);
  }

  const synthReportKeys = new Set<string>();
  const reportItems: Item<Material>[] = [];
  for (const [evRef, rep] of latestByEvent) {
    const synthKey = liveReportArchiveKey(rep.key);
    const synthRef = ref(rep.by, synthKey);
    if (gone.has(synthRef)) continue;
    synthReportKeys.add(synthKey);
    const ed = edits.get(synthRef);
    const sameAuthor = ed !== undefined && v02.links.did(ed.by) === v02.links.did(rep.by);
    const title = sameAuthor && ed.body.title !== undefined && ed.body.title.trim() !== "" ? ed.body.title : rep.body.title;
    const about = sameAuthor && ed.body.body !== undefined ? ed.body.body : rep.body.about;
    reportItems.push({
      cid: rep.cid,
      by: rep.by,
      to: rep.to,
      key: synthKey,
      at: rep.at,
      pending: rep.pending,
      ...(rep.archived === true ? { archived: true } : {}),
      body: {
        kind: "note",
        title: title.trim() || "Live Discussion",
        text: formatLiveReportSummary({ ...rep.body, ...(about !== undefined ? { about } : {}) }),
        event: evRef,
      },
    });
  }

  const baseItems = archiveFromHeld(held, city, v02)
    .filter((it) => !(it.key.startsWith("live-") && synthReportKeys.has(it.key)))
    .map((it) => {
      const itemRef = ref(it.by, it.key);
      const connEvent = it.body.event === undefined ? connectedEvents.get(itemRef) : undefined;
      const ed = edits.get(itemRef);
      const sameAuthor = ed !== undefined && v02.links.did(ed.by) === v02.links.did(it.by);
      const title = sameAuthor && ed.body.title !== undefined && ed.body.title.trim() !== "" ? ed.body.title : it.body.title;
      const text = sameAuthor && it.body.kind === "note" && ed.body.body !== undefined ? ed.body.body : it.body.text;
      const about = sameAuthor && it.body.kind === "link" && ed.body.body !== undefined ? ed.body.body : it.body.about;
      const desc = sameAuthor && ed.body.desc !== undefined ? ed.body.desc : it.body.desc;
      const site = sameAuthor && ed.body.site !== undefined ? ed.body.site : it.body.site;
      const event = it.body.event ?? connEvent;
      if (
        event === it.body.event &&
        title === it.body.title &&
        text === it.body.text &&
        about === it.body.about &&
        desc === it.body.desc &&
        site === it.body.site
      ) {
        return it;
      }
      return {
        ...it,
        body: {
          ...it.body,
          title,
          ...(event !== undefined ? { event } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(about !== undefined ? { about } : {}),
          ...(desc !== undefined ? { desc } : {}),
          ...(site !== undefined ? { site } : {}),
        },
      };
    });

  return [...baseItems, ...reportItems];
}

function takesWithV02(held: readonly HeldRecord[], city: CityView, v02: V02Archive, connectedEvents?: ReadonlyMap<string, string>): Take[] {
  const residents = new Set(city.residents);
  const real = parseHeld(held, Takes, city.did).filter((t) => residents.has(v02.links.did(t.by)));
  return v02.with(Takes, real).map((t): Take => {
    const rawEvent = t.body.event || connectedEvents?.get(`${t.by}~tape-${t.key}`) || "";
    const event = rawEvent ? v02.here(rawEvent) : t.body.event;
    return event === t.body.event ? t : { ...t, body: { ...t.body, event } };
  });
}

interface PlazaSlice {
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

const RELEVANT = new Set(["plaza/show", "live/report", "sola/auto", "sola/account", "v02/link", "garden/name", CITY_CARD_TYPE]);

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
      { to: city, type: "live/report" },
      { to: city, type: "plaza/show" },
      { to: city, type: "sola/auto" },
      { to: city, type: "sola/account" },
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
    version: 8,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isRelevant(rec.header.type)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state): PlazaSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const shows = parseHeld(all, Shows, city);
      const connects = v02.with(PlazaConnects, parseHeld(all, PlazaConnects, city));
      const arcEdits = v02.with(PlazaArcEdits, parseHeld(all, PlazaArcEdits, city));
      const connectedEvents = connectedEventsMap(connects, v02);
      const editsMap = newestEditsMap(arcEdits, v02);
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
        archive: (view) => itemsWithConnectsAndEdits(all, view, v02, connectedEvents, editsMap),
        files: (view) => filesWithV02(all, view, v02, connectedEvents, editsMap),
        decks: (view) => decksWithV02(all, view, v02, connectedEvents),
        takes: (view) => takesWithV02(all, view, v02, connectedEvents),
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
