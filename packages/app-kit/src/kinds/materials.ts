import type { CityView } from "@pol/contract/city";
import type { Paths } from "@pol/contract/projection";
import { compareCid, EMPTY_PATHS, entriesOf, latest, retractPath, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { archiveFilesFromHeld, archiveFromHeld, FileMaterials, Hidden, Marks, Materials } from "./archive.ts";
import { calendarFromHeld, type DomainCalendarSnap, ref } from "./events.ts";
import { formatLiveReportSummary, LIVE_PACK_TYPE, type LiveReport, LiveReports, liveReportArchiveKey } from "./live.ts";
import { type Take, Takes, type TranscriptFile } from "./tape.ts";
import { parseHeld, type V02Archive, v02FromHeld } from "./v02.ts";

/** Supported Archive material kinds exposed to studio pickers. */
export type MaterialKind = "image" | "video" | "audio" | "text" | "link" | "file";

/** Provenance bucket: public City Archive item or the resident's own private Archive item. */
export type MaterialSource = "archive" | "private";

/** Timestamped speaker quote extracted from a `tape/take` recording and optional transcript. */
export interface TapeQuote {
  readonly timeMs: number;
  readonly timeLabel: string;
  readonly speaker: string;
  readonly text: string;
  readonly marked: boolean;
}

/** An Archive event or topic channel for filtering materials. */
export interface MaterialChannel {
  readonly id: string;
  readonly kind: "event" | "topic";
  readonly title: string;
  readonly at: number;
  readonly tz?: string;
  readonly tags?: readonly string[];
}

/** Unified Archive material item folded from public or author-private `arc/*` and `tape/take` records. */
export interface ArchiveMaterialItem {
  readonly id: string;
  readonly ref: string;
  readonly source: MaterialSource;
  readonly kind: MaterialKind;
  readonly title: string;
  readonly excerpt: string;
  readonly fullText?: string;
  readonly url?: string;
  readonly cid?: string;
  readonly mime?: string;
  readonly size?: number;
  readonly fileCid?: string;
  readonly fileMime?: string;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly authorDid?: string;
  readonly authorNameOverride?: string;
  readonly channelRef?: string;
  readonly channelTitle?: string;
  readonly eventRef?: string;
  readonly eventStart?: number;
  readonly eventTz?: string;
  readonly tags: readonly string[];
  readonly at: number;
  readonly tapeKey?: string;
  readonly tapeDurationMs?: number;
  readonly tapeTextCid?: string;
  readonly tapeWave?: string;
  readonly inlineQuotes?: readonly TapeQuote[];
}

/** City-resolved Archive material collections for a specific `CityView`. */
export interface ArchiveMaterialsResolved {
  readonly channels: readonly MaterialChannel[];
  readonly archiveMaterials: readonly ArchiveMaterialItem[];
  readonly ownPrivateMaterials: readonly ArchiveMaterialItem[];
  readonly takesByItemId: ReadonlyMap<string, Take>;
}

/** Pure projection view returned by `archiveMaterialsUnit`. */
export interface ArchiveMaterialsFolded {
  readonly resolve: (city: CityView, sharedCalendar?: DomainCalendarSnap) => ArchiveMaterialsResolved;
}

const ArcChannelBody = s.object({
  title: s.text(80),
  about: s.optional(s.string(400)),
  status: s.optional(s.oneOf("open", "closed")),
  set: s.optional(s.boolean()),
});
const ArcChannels = record("arc/channel", ArcChannelBody);

const ArcConnectBody = s.object({
  chan: s.string(600),
  to: s.string(600),
  off: s.optional(s.boolean()),
});
const ArcConnects = record("arc/connect", ArcConnectBody);

const ArcEditBody = s.object({
  title: s.optional(s.string(120)),
  body: s.optional(s.string(20_000)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
});
type ArcEditVal = Infer<typeof ArcEditBody>;
const ArcEdits = record("arc/edit", ArcEditBody);

const ArcSharerBody = s.object({
  sharer: s.object({
    by: s.optional(s.string(600)),
    who: s.optional(s.string(40)),
    url: s.optional(s.string(500)),
  }),
});
const ArcSharers = record("arc/sharer", ArcSharerBody);

function isRelevantType(type: string, includeEvents: boolean): boolean {
  if (
    type.startsWith("arc/") ||
    type === "tape/take" ||
    type === "live/report" ||
    type === "v02/link" ||
    type.startsWith("v02-arc/") ||
    type.startsWith("v02-tape/")
  ) {
    return true;
  }
  if (!includeEvents) return false;
  return type.startsWith("ev/") || type === "sola/auto" || type.startsWith("v02-ev/");
}

function cleanTagList(lists: readonly (readonly string[] | undefined)[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const raw of list) {
      const clean = raw.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/** Formats milliseconds into `MM:SS` clock text. */
export function formatMaterialClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const sRem = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(sRem).padStart(2, "0")}`;
}

/** Formats an epoch timestamp into a `YYYY-MM-DD` calendar key in `tz` (falling back to UTC). */
export function materialDayKey(ms: number, tz?: string): string {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  }
}

/** Extracts speaker-attributed quotes from a `tape/take` and an optional parsed `TranscriptFile`. */
export function extractTapeQuotes(take: Take, transcript?: TranscriptFile): readonly TapeQuote[] {
  const speakerNames = new Map<string, string>();
  for (const sp of take.body.speakers ?? []) {
    if (sp.name.trim()) speakerNames.set(sp.sp, sp.name.trim());
  }
  const marks = take.body.marks ?? [];
  const quotes: TapeQuote[] = [];
  const seenKeys = new Set<string>();

  if (transcript && transcript.segs.length > 0) {
    for (const mark of marks) {
      let best = transcript.segs[0];
      let bestDist = Number.POSITIVE_INFINITY;
      for (const seg of transcript.segs) {
        const dist = Math.abs(seg.t - mark.at);
        if (dist < bestDist && seg.text.trim()) {
          best = seg;
          bestDist = dist;
        }
      }
      if (best && bestDist <= 30_000 && best.text.trim()) {
        const k = `${best.t}:${best.text.trim()}`;
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          quotes.push({
            timeMs: best.t,
            timeLabel: formatMaterialClock(best.t),
            speaker: speakerNames.get(best.sp) ?? (best.sp || "讲者"),
            text: mark.text?.trim() ? `${best.text.trim()}（${mark.text.trim()}）` : best.text.trim(),
            marked: true,
          });
        }
      } else if (mark.text?.trim()) {
        const k = `mark:${mark.at}:${mark.text.trim()}`;
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          quotes.push({
            timeMs: mark.at,
            timeLabel: formatMaterialClock(mark.at),
            speaker: "重点标记",
            text: mark.text.trim(),
            marked: true,
          });
        }
      }
    }

    for (const seg of transcript.segs) {
      if (quotes.length >= 12) break;
      const clean = seg.text.trim();
      if (clean.length < 10) continue;
      const k = `${seg.t}:${clean}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      quotes.push({
        timeMs: seg.t,
        timeLabel: formatMaterialClock(seg.t),
        speaker: speakerNames.get(seg.sp) ?? (seg.sp || "讲者"),
        text: clean,
        marked: false,
      });
    }
  } else {
    for (const mark of marks) {
      if (!mark.text?.trim()) continue;
      quotes.push({
        timeMs: mark.at,
        timeLabel: formatMaterialClock(mark.at),
        speaker: "重点标记",
        text: mark.text.trim(),
        marked: true,
      });
    }
  }

  return quotes;
}

interface EventMeta {
  readonly title: string;
  readonly start: number;
  readonly tz?: string;
  readonly tags: readonly string[];
}

/** Pure order-invariant fold unit over visible City Archive materials and the resident's own private Archive items. */
export function archiveMaterialsUnit(
  city: string,
  key = "archive.materials",
  includeEvents = true,
): Unit<Paths<HeldRecord>, ArchiveMaterialsFolded> {
  return {
    key,
    reads: [
      ...(includeEvents
        ? [
            { to: city, type: "ev/*" },
            { to: city, type: "sola/auto" },
            { to: city, by: city, type: "ev/*" },
          ]
        : []),
      { to: city, type: "arc/*" },
      { to: city, type: "tape/take" },
      { to: city, type: "live/report" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "arc/item" },
      { to: city, by: city, type: "arc/file" },
      { to: city, by: city, type: "tape/take" },
    ],
    settleMs: 32,
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isRelevantType(rec.header.type, includeEvents)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state): ArchiveMaterialsFolded {
      const all = entriesOf(state)
        .slice()
        .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.rawCid.compare(b.rawCid)))
        .map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const rawItems = v02.with(Materials, parseHeld(all, Materials, city));
      const rawFiles = v02.with(FileMaterials, parseHeld(all, FileMaterials, city));
      const arcMarks = parseHeld(all, Marks, city);
      const arcHidden = parseHeld(all, Hidden, city);
      const arcEdits = parseHeld(all, ArcEdits, city);
      const arcSharers = parseHeld(all, ArcSharers, city);
      const arcChannels = parseHeld(all, ArcChannels, city);
      const arcConnects = parseHeld(all, ArcConnects, city);
      const realTakes = v02.with(Takes, parseHeld(all, Takes, city));
      const rawReports = parseHeld(all, LiveReports, city);

      const editByRef = new Map<string, Item<ArcEditVal>>();
      for (const ed of [...arcEdits].sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
        if (!editByRef.has(ed.key)) editByRef.set(ed.key, ed);
      }

      const sharerByRef = new Map<string, { by?: string | undefined; who?: string | undefined }>();
      for (const sh of [...arcSharers].sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
        if (!sharerByRef.has(sh.key)) sharerByRef.set(sh.key, sh.body.sharer);
      }

      const connectMap = new Map<string, { chan: string; to: string; off: boolean; at: number }>();
      for (const conn of [...arcConnects].sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
        const chanRef = v02.here(conn.body.chan);
        const toRef = v02.here(conn.body.to);
        const k = `${chanRef}|${toRef}`;
        if (!connectMap.has(k)) {
          connectMap.set(k, { chan: chanRef, to: toRef, off: conn.body.off === true, at: conn.at });
        }
      }

      const placedChansByTo = new Map<string, string[]>();
      const activeConns = [...connectMap.values()].filter((c) => !c.off).sort((a, b) => b.at - a.at);
      for (const conn of activeConns) {
        const prev = placedChansByTo.get(conn.to) ?? [];
        if (!prev.includes(conn.chan)) placedChansByTo.set(conn.to, [...prev, conn.chan]);
      }

      return {
        resolve(cityView: CityView, sharedCalendar?: DomainCalendarSnap): ArchiveMaterialsResolved {
          const mapEvent = sharedCalendar?.hereEvent
            ? (raw: string): string => sharedCalendar.hereEvent?.(v02.here(raw)) ?? v02.here(raw)
            : (raw: string): string => v02.here(raw);
          const mergedV02: V02Archive = sharedCalendar?.hereEvent ? { ...v02, here: mapEvent } : v02;
          const cal = (sharedCalendar ? sharedCalendar.happenings : calendarFromHeld(all, cityView, v02)).filter(
            (e) => e.standing === "on",
          );
          const eventByRef = new Map<string, EventMeta>();
          const channels: MaterialChannel[] = [];

          for (const ev of cal) {
            const tags = cleanTagList([ev.body.tags]);
            eventByRef.set(ev.ref, {
              title: ev.body.title,
              start: ev.body.start,
              ...(ev.body.tz ? { tz: ev.body.tz } : {}),
              tags,
            });
            channels.push({
              id: ev.ref,
              kind: "event",
              title: ev.body.title,
              at: ev.body.start,
              ...(ev.body.tz ? { tz: ev.body.tz } : {}),
              ...(tags.length > 0 ? { tags } : {}),
            });
          }

          const topicTitleByRef = new Map<string, string>();
          for (const ch of arcChannels) {
            if (ch.body.set === true && !cityView.holders.coordinator.includes(ch.by)) continue;
            const chRef = ref(ch.by, ch.key);
            topicTitleByRef.set(chRef, ch.body.title);
            channels.push({
              id: chRef,
              kind: "topic",
              title: ch.body.title,
              at: ch.at,
            });
          }
          channels.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          const resolveAuthor = (
            byDid: string,
            itemRef: string,
            inlineSharer?: { by?: string | undefined; who?: string | undefined },
          ): { authorDid: string; authorNameOverride?: string } => {
            const over = sharerByRef.get(itemRef) ?? inlineSharer;
            if (over?.who?.trim()) return { authorDid: byDid, authorNameOverride: over.who.trim() };
            if (over?.by?.trim()) return { authorDid: over.by.trim() };
            return { authorDid: byDid };
          };

          const resolveContext = (
            itemRef: string,
            rawEvent?: string,
            ownTags?: readonly string[],
          ): {
            channelRef?: string;
            channelTitle?: string;
            eventRef?: string;
            eventStart?: number;
            eventTz?: string;
            tags: readonly string[];
          } => {
            const directEvRef = rawEvent ? mergedV02.here(rawEvent) : undefined;
            const connected = placedChansByTo.get(itemRef) ?? [];
            const connectedEventRefs = connected.filter((c) => eventByRef.has(c));
            const primaryEvRef = directEvRef && eventByRef.has(directEvRef) ? directEvRef : (connectedEventRefs[0] ?? directEvRef);
            const primaryEv = primaryEvRef ? eventByRef.get(primaryEvRef) : undefined;
            const inheritedTagLists: (readonly string[] | undefined)[] = [
              primaryEv?.tags,
              ...connectedEventRefs.map((r) => eventByRef.get(r)?.tags),
              ownTags,
            ];
            const tags = cleanTagList(inheritedTagLists);

            if (primaryEvRef && primaryEv) {
              return {
                channelRef: primaryEvRef,
                channelTitle: primaryEv.title,
                eventRef: primaryEvRef,
                eventStart: primaryEv.start,
                ...(primaryEv.tz ? { eventTz: primaryEv.tz } : {}),
                tags,
              };
            }
            for (const cRef of connected) {
              const tpTitle = topicTitleByRef.get(cRef);
              if (tpTitle !== undefined) {
                return { channelRef: cRef, channelTitle: tpTitle, tags };
              }
            }
            if (primaryEvRef) return { channelRef: primaryEvRef, eventRef: primaryEvRef, tags };
            return { tags };
          };

          const archiveMaterials: ArchiveMaterialItem[] = [];
          const takesByItemId = new Map<string, Take>();
          const residents = new Set(cityView.residents);
          const inOffice = new Set([...cityView.holders.curator, ...cityView.holders.coordinator]);
          const coordinators = new Set(cityView.holders.coordinator);

          const hiddenRefs = new Set(arcHidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
          const itemAuthorByRef = new Map<string, string>();
          for (const it of rawItems) itemAuthorByRef.set(ref(it.by, it.key), it.by);
          for (const f of rawFiles) itemAuthorByRef.set(ref(f.by, f.key), f.by);
          for (const rep of rawReports) itemAuthorByRef.set(ref(rep.by, liveReportArchiveKey(rep.key)), rep.by);
          for (const m of arcMarks) {
            if (m.body.to === "open") continue;
            const byAuthor = itemAuthorByRef.get(m.key) === m.by;
            const byCoord = coordinators.has(m.by) && m.body.to !== "mine";
            if (byAuthor || byCoord) hiddenRefs.add(m.key);
          }

          const visibleFiles = archiveFilesFromHeld(all, cityView, mergedV02);
          for (const f of visibleFiles) {
            const itemRef = ref(f.by, f.key);
            const ed = editByRef.get(itemRef);
            const title = (ed && ed.by === f.by && ed.body.title !== undefined ? ed.body.title : f.body.title).trim();
            const about = (ed && ed.by === f.by && ed.body.body !== undefined ? ed.body.body : (f.body.about ?? "")).trim();
            const ctxInfo = resolveContext(itemRef, f.body.event);
            const isImg = f.body.kind === "image";
            const isVid = f.body.kind === "video";
            const cid = isImg || isVid ? f.body.file.cid : f.body.cover?.cid;
            const mime = isImg || isVid ? f.body.file.type : f.body.cover?.type;
            const auth = resolveAuthor(f.by, itemRef, f.body.sharer);

            archiveMaterials.push({
              id: `arc:${itemRef}`,
              ref: itemRef,
              source: "archive",
              kind: isImg ? "image" : isVid ? "video" : "file",
              title: title || (isImg ? "活动配图" : isVid ? (f.body.file.name ?? "视频") : (f.body.file.name ?? "文档")),
              excerpt: about || title,
              ...(cid ? { cid } : {}),
              ...(mime ? { mime } : {}),
              size: f.body.file.size,
              fileCid: f.body.file.cid,
              fileMime: f.body.file.type,
              ...(isVid && f.body.cover?.cid ? { posterCid: f.body.cover.cid, posterMime: f.body.cover.type } : {}),
              ...(f.body.w !== undefined ? { width: f.body.w } : {}),
              ...(f.body.h !== undefined ? { height: f.body.h } : {}),
              ...(f.body.dur !== undefined ? { durationMs: f.body.dur } : {}),
              ...auth,
              ...ctxInfo,
              at: f.at,
            });
          }

          const publicTakeKeys = new Set<string>();
          for (const take of realTakes) {
            if (!take.archived && !residents.has(take.by)) continue;
            const companionKey = `tape-${take.key}`;
            const companionRef = ref(take.by, companionKey);
            const companionItem = rawItems.find((it) => it.by === take.by && it.key === companionKey);
            if (companionItem?.body.private === true || hiddenRefs.has(companionRef)) continue;
            const takeRef = ref(take.by, take.key);
            publicTakeKeys.add(companionKey);
            const itemId = `arc:${takeRef}`;
            takesByItemId.set(itemId, take);

            const ctxInfo = resolveContext(companionRef, take.body.event, companionItem?.body.tags);
            const fallbackCtx = ctxInfo.channelRef ? ctxInfo : resolveContext(takeRef, take.body.event, companionItem?.body.tags);
            const wave = (take.body.parts ?? [])
              .map((p) => p.lv)
              .join("")
              .slice(0, 120);
            const inlineQuotes = extractTapeQuotes(take);
            const durMs = (take.body.parts ?? []).reduce((sum, p) => sum + p.dur, 0);

            archiveMaterials.push({
              id: itemId,
              ref: takeRef,
              source: "archive",
              kind: "audio",
              title: take.body.title.trim(),
              excerpt: inlineQuotes[0]?.text ?? "",
              authorDid: take.by,
              ...fallbackCtx,
              at: take.at,
              tapeKey: take.key,
              ...(durMs > 0 ? { tapeDurationMs: durMs } : {}),
              ...(take.body.text?.file ? { tapeTextCid: take.body.text.file } : {}),
              ...(wave ? { tapeWave: wave } : {}),
              ...(inlineQuotes.length > 0 ? { inlineQuotes } : {}),
            });
          }

          const calByRef = new Map(cal.map((ev) => [ev.ref, ev]));
          const latestReportByEvent = new Map<string, LiveReport>();
          const sortedReports = [...rawReports].sort(
            (a, b) => b.body.archivedAt - a.body.archivedAt || b.at - a.at || compareCid(b.cid, a.cid),
          );
          for (const rep of sortedReports) {
            const evRef = mergedV02.here(rep.body.event);
            if (!evRef || latestReportByEvent.has(evRef)) continue;
            const ev = calByRef.get(evRef);
            if (!ev) continue;
            const canMod = ev.host === rep.by || (ev.hosts?.includes(rep.by) ?? false) || coordinators.has(rep.by);
            if (!canMod) continue;
            latestReportByEvent.set(evRef, rep);
          }

          const publicReportKeys = new Set<string>();
          for (const [evRef, rep] of latestReportByEvent) {
            const companionKey = liveReportArchiveKey(rep.key);
            const companionRef = ref(rep.by, companionKey);
            const companionItem = rawItems.find((it) => it.by === rep.by && it.key === companionKey);
            if (companionItem?.body.private === true || hiddenRefs.has(companionRef)) continue;
            publicReportKeys.add(companionKey);
            const ed = editByRef.get(companionRef);
            const title = (ed && ed.by === rep.by && ed.body.title !== undefined ? ed.body.title : rep.body.title).trim();
            const about = ed && ed.by === rep.by && ed.body.body !== undefined ? ed.body.body : rep.body.about;
            const fullText = formatLiveReportSummary({ ...rep.body, ...(about !== undefined ? { about } : {}) });
            const ctxInfo = resolveContext(companionRef, evRef, companionItem?.body.tags);
            const auth = resolveAuthor(rep.by, companionRef, companionItem?.body.sharer);

            archiveMaterials.push({
              id: `arc:${companionRef}`,
              ref: companionRef,
              source: "archive",
              kind: "text",
              title: title || "现场讨论",
              excerpt: (about?.trim() || rep.body.agree?.trim() || fullText).slice(0, 220),
              fullText,
              fileCid: rep.body.pack.file,
              fileMime: LIVE_PACK_TYPE,
              size: rep.body.pack.size,
              ...auth,
              ...ctxInfo,
              at: rep.at,
            });
          }

          const visibleItems = archiveFromHeld(all, cityView, mergedV02);
          for (const item of visibleItems) {
            if (item.key.startsWith("tape-") && publicTakeKeys.has(item.key)) continue;
            if (item.key.startsWith("live-") && publicReportKeys.has(item.key)) continue;
            const itemRef = ref(item.by, item.key);
            const ed = editByRef.get(itemRef);
            const title = (ed && ed.by === item.by && ed.body.title !== undefined ? ed.body.title : item.body.title).trim();
            const ctxInfo = resolveContext(itemRef, item.body.event, item.body.tags);
            const auth = resolveAuthor(item.by, itemRef, item.body.sharer);

            if (item.body.kind === "link") {
              const desc = (
                ed && ed.by === item.by && ed.body.desc !== undefined ? ed.body.desc : (item.body.about ?? item.body.desc ?? "")
              ).trim();
              archiveMaterials.push({
                id: `arc:${itemRef}`,
                ref: itemRef,
                source: "archive",
                kind: "link",
                title: title || (item.body.url ?? "外部链接"),
                excerpt: desc || (item.body.url ?? ""),
                ...(item.body.url ? { url: item.body.url } : {}),
                ...(item.body.pic?.cid ? { cid: item.body.pic.cid, mime: item.body.pic.type, size: item.body.pic.size } : {}),
                ...auth,
                ...ctxInfo,
                at: item.at,
              });
            } else {
              const fullText = (ed && ed.by === item.by && ed.body.body !== undefined ? ed.body.body : (item.body.text ?? "")).trim();
              archiveMaterials.push({
                id: `arc:${itemRef}`,
                ref: itemRef,
                source: "archive",
                kind: "text",
                title: title || (fullText.split("\n")[0]?.slice(0, 48) ?? "现场手记"),
                excerpt: fullText.slice(0, 220),
                fullText,
                ...auth,
                ...ctxInfo,
                at: item.at,
              });
            }
          }

          archiveMaterials.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          const ownPrivateMaterials: ArchiveMaterialItem[] = [];
          const me = cityView.me;
          if (me) {
            const latestOwnMark = new Map<string, string>();
            for (const m of [...arcMarks].filter((x) => x.by === me).sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
              if (!latestOwnMark.has(m.key)) latestOwnMark.set(m.key, m.body.to);
            }

            for (const f of rawFiles) {
              if (f.by !== me) continue;
              const itemRef = ref(f.by, f.key);
              const markState = latestOwnMark.get(itemRef);
              if (markState === "drop") continue;
              if (!((f.body.private === true && markState !== "open") || markState === "mine")) continue;
              const ed = editByRef.get(itemRef);
              const title = (ed && ed.by === f.by && ed.body.title !== undefined ? ed.body.title : f.body.title).trim();
              const about = (ed && ed.by === f.by && ed.body.body !== undefined ? ed.body.body : (f.body.about ?? "")).trim();
              const ctxInfo = resolveContext(itemRef, f.body.event);
              const isImg = f.body.kind === "image";
              const isVid = f.body.kind === "video";
              const cid = isImg || isVid ? f.body.file.cid : f.body.cover?.cid;
              const mime = isImg || isVid ? f.body.file.type : f.body.cover?.type;
              ownPrivateMaterials.push({
                id: `priv:${itemRef}`,
                ref: itemRef,
                source: "private",
                kind: isImg ? "image" : isVid ? "video" : "file",
                title:
                  title || (isImg ? "不公开图片素材" : isVid ? (f.body.file.name ?? "不公开视频") : (f.body.file.name ?? "不公开文档")),
                excerpt: about || "仅自己可见的档案素材",
                ...(cid ? { cid } : {}),
                ...(mime ? { mime } : {}),
                size: f.body.file.size,
                fileCid: f.body.file.cid,
                fileMime: f.body.file.type,
                ...(isVid && f.body.cover?.cid ? { posterCid: f.body.cover.cid, posterMime: f.body.cover.type } : {}),
                ...(f.body.w !== undefined ? { width: f.body.w } : {}),
                ...(f.body.h !== undefined ? { height: f.body.h } : {}),
                ...(f.body.dur !== undefined ? { durationMs: f.body.dur } : {}),
                authorDid: me,
                ...ctxInfo,
                at: f.at,
              });
            }

            for (const item of rawItems) {
              if (item.by !== me) continue;
              const itemRef = ref(item.by, item.key);
              const markState = latestOwnMark.get(itemRef);
              if (markState === "drop") continue;
              if (!((item.body.private === true && markState !== "open") || markState === "mine")) continue;
              const ed = editByRef.get(itemRef);
              const title = (ed && ed.by === item.by && ed.body.title !== undefined ? ed.body.title : item.body.title).trim();
              const fullText = (
                ed && ed.by === item.by && ed.body.body !== undefined ? ed.body.body : (item.body.text ?? item.body.about ?? "")
              ).trim();
              const ctxInfo = resolveContext(itemRef, item.body.event, item.body.tags);
              ownPrivateMaterials.push({
                id: `priv:${itemRef}`,
                ref: itemRef,
                source: "private",
                kind: item.body.kind === "link" ? "link" : "text",
                title: title || (item.body.kind === "link" ? (item.body.url ?? "不公开链接") : "不公开手记"),
                excerpt: fullText.slice(0, 220) || (item.body.url ?? "仅自己可见的档案素材"),
                ...(fullText ? { fullText } : {}),
                ...(item.body.url ? { url: item.body.url } : {}),
                ...(item.body.pic?.cid ? { cid: item.body.pic.cid, mime: item.body.pic.type, size: item.body.pic.size } : {}),
                authorDid: me,
                ...ctxInfo,
                at: item.at,
              });
            }
          }

          ownPrivateMaterials.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          return {
            channels,
            archiveMaterials,
            ownPrivateMaterials,
            takesByItemId,
          };
        },
      };
    },
  };
}
