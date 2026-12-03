import {
  type ArchiveMaterialsFolded,
  archiveMaterialsUnit,
  blobSchema,
  citySpacesUnit,
  EMPTY_PATHS,
  entriesOf,
  eventHeldUnit,
  type FormsUnitView,
  formsUnit,
  type HeldRecord,
  type Infer,
  type Item,
  isReading,
  latest,
  type Paths,
  record,
  retractPath,
  type SpaceSlice,
  s,
  Takes,
  type Unit,
} from "@pol/app-kit";
import type { ImportedTapeTake, PodcastShow, PublishedEpisode, StoredAsset } from "./model.ts";

type ChapterItem = PublishedEpisode["chapters"][number];
type EpisodeKind = PublishedEpisode["kind"];

const FileAtSchema = s.object({
  path: s.string(300),
  hash: s.string(64),
  mime: s.string(80),
  size: s.int(),
  cid: s.optional(s.string(200)),
  blob: s.optional(blobSchema),
});

const ChapterRecordSchema = s.object({
  id: s.optional(s.string(64)),
  t: s.int(),
  title: s.text(160),
  url: s.optional(s.string(1000)),
});

const ShowBodySchema = s.object({
  title: s.text(80),
  about: s.string(2000),
  author: s.optional(s.string(200)),
  email: s.optional(s.string(254)),
  lang: s.optional(s.string(35)),
  category: s.optional(s.string(40)),
  explicit: s.optional(s.boolean()),
  cover: s.optional(FileAtSchema),
  guid: s.optional(s.string(100)),
  appleVerify: s.optional(s.string(200)),
  feedUrl: s.optional(s.string(2000)),
});

const EpisodeBodySchema = s.object({
  show: s.string(600),
  title: s.text(120),
  about: s.string(4000),
  audio: s.optional(s.string(2000)),
  at: s.int(),
  dur: s.optional(s.int()),
  n: s.optional(s.int()),
  season: s.optional(s.int()),
  type: s.optional(s.oneOf("full", "trailer", "bonus")),
  file: s.optional(FileAtSchema),
  cover: s.optional(FileAtSchema),
  transcript: s.optional(FileAtSchema),
  guests: s.optional(s.array(s.string(80), 20)),
  chapters: s.optional(s.array(ChapterRecordSchema, 200)),
});

type ShowRecord = Infer<typeof ShowBodySchema>;
type EpisodeRecord = Infer<typeof EpisodeBodySchema>;
type FileAtRecord = Infer<typeof FileAtSchema>;

export const Shows = record("pod/show", ShowBodySchema);
const Episodes = record("pod/episode", EpisodeBodySchema);

function toStoredAsset(f: FileAtRecord | undefined): StoredAsset | undefined {
  if (!f) return undefined;
  return {
    cid: f.cid ?? "",
    hash: f.hash,
    mime: f.mime,
    size: f.size,
    path: f.path,
  };
}

function toShow(item: Item<ShowRecord>): PodcastShow {
  const cover = toStoredAsset(item.body.cover);
  return {
    ref: `${item.by}~${item.key}`,
    key: item.key,
    cid: item.cid,
    by: item.by,
    at: item.at,
    pending: item.pending,
    title: item.body.title,
    about: item.body.about,
    author: item.body.author ?? "",
    email: item.body.email ?? "",
    lang: item.body.lang ?? "zh-CN",
    category: item.body.category ?? "Technology",
    explicit: item.body.explicit === true,
    guid: item.body.guid ?? "",
    appleVerify: item.body.appleVerify ?? "",
    feedUrl: item.body.feedUrl ?? "",
    ...(cover ? { cover } : {}),
  };
}

function toEpisode(item: Item<EpisodeRecord>): PublishedEpisode {
  const file = toStoredAsset(item.body.file);
  const cover = toStoredAsset(item.body.cover);
  const transcript = toStoredAsset(item.body.transcript);
  const chapters: ChapterItem[] = (item.body.chapters ?? []).map((c, idx) => ({
    id: c.id ?? `ch-${idx + 1}`,
    startMs: c.t,
    title: c.title,
    ...(c.url ? { url: c.url } : {}),
  }));
  const kind: EpisodeKind = item.body.type ?? "full";
  return {
    key: item.key,
    cid: item.cid,
    by: item.by,
    at: item.body.at || item.at,
    pending: item.pending,
    show: item.body.show,
    title: item.body.title,
    about: item.body.about,
    ...(item.body.audio ? { audioUrl: item.body.audio } : {}),
    durationSec: item.body.dur ?? 0,
    ...(item.body.n !== undefined ? { episodeNumber: item.body.n } : {}),
    ...(item.body.season !== undefined ? { season: item.body.season } : {}),
    kind,
    guests: item.body.guests ?? [],
    chapters,
    ...(file ? { file } : {}),
    ...(cover ? { cover } : {}),
    ...(transcript ? { transcript } : {}),
  };
}

/** Pure order-invariant fold over `pod/show` records in `city`. */
export function podShowsUnit(city: string): Unit<Paths<HeldRecord>, readonly PodcastShow[]> {
  return {
    key: "podcast.shows",
    reads: [{ to: city, type: "pod/show" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== "pod/show") return state;
      if (isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const out: PodcastShow[] = [];
      for (const entry of entriesOf(state)) {
        const parsed = Shows.parse(entry.value);
        if (parsed) out.push(toShow(parsed));
      }
      return out.sort((a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
    },
  };
}

/** Pure order-invariant fold over `pod/episode` records in `city`. */
export function podEpisodesUnit(city: string): Unit<Paths<HeldRecord>, readonly PublishedEpisode[]> {
  return {
    key: "podcast.episodes",
    reads: [{ to: city, type: "pod/episode" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== "pod/episode") return state;
      if (isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const out: PublishedEpisode[] = [];
      for (const entry of entriesOf(state)) {
        const parsed = Episodes.parse(entry.value);
        if (parsed) out.push(toEpisode(parsed));
      }
      return out.sort((a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
    },
  };
}

/** Pure order-invariant fold over `tape/take` records so existing recordings can be imported into an episode. */
export function podTapeUnit(city: string): Unit<Paths<HeldRecord>, readonly ImportedTapeTake[]> {
  return {
    key: "podcast.tapes",
    reads: [{ to: city, type: "tape/take" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== "tape/take") return state;
      if (isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const takes: ImportedTapeTake[] = [];
      for (const entry of entriesOf(state)) {
        const parsed = Takes.parse(entry.value);
        if (!parsed) continue;
        const parts = parsed.body.parts ?? [];
        const durationMs = parts.reduce((sum, p) => sum + p.dur, 0);
        const evRef = parsed.body.event.trim();
        const speakerRows = parsed.body.speakers ?? [];
        const speakers: Record<string, string> = {};
        for (const s of speakerRows) {
          const sp = s.sp.trim();
          const name = s.name.trim();
          if (sp && name) speakers[sp] = name;
        }
        takes.push({
          key: parsed.key,
          by: parsed.by,
          title: parsed.body.title,
          start: parsed.body.start,
          durationMs,
          partCids: parts.map((p) => ({ cid: p.file, mime: p.mime, size: p.size, durMs: p.dur })),
          marks: (parsed.body.marks ?? []).map((m) => ({ atMs: m.at, text: m.text ?? "" })),
          ...(evRef ? { eventRef: evRef } : {}),
          ...(parsed.body.text ? { transcriptCid: parsed.body.text.file } : {}),
          ...(Object.keys(speakers).length > 0 ? { speakers } : {}),
        });
      }
      return takes.sort((a, b) => b.start - a.start || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },
  };
}

/** Pure order-invariant fold over visible City Archive and own private Archive materials for `@pol-market/podcast`. */
export function podMaterialsUnit(city: string, includeEvents = true): Unit<Paths<HeldRecord>, ArchiveMaterialsFolded> {
  return archiveMaterialsUnit(city, "podcast.materials", includeEvents);
}

/** The city's event records 播客 reads its events from (calendarFromHeld), under its own key. */
export function podEventsUnit(city: string): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  return eventHeldUnit(city, "podcast.events");
}

/** Pure order-invariant fold over city space items, holds, reviews and place lists for `@pol-market/podcast`. */
export function podSpacesUnit(city: string, includeEvents = true): Unit<Paths<HeldRecord>, SpaceSlice> {
  return citySpacesUnit(city, "podcast.spaces", includeEvents);
}

/** Pure order-invariant fold over screening form definitions, entries and reviews for `@pol-market/podcast`. */
export function podFormsUnit(city: string): Unit<Paths<HeldRecord>, FormsUnitView> {
  return formsUnit(city, "podcast.forms");
}
