// Pure order-invariant projection unit for `@pol-market/post` material discovery:
// folds public City Archive records (`arc/*`, `tape/take`, `ev/*`, `v02/*`) and
// the resident's private Archive items (`private`/`mine`) into unified
// `MaterialChannel` and `MaterialItem` lists without cross-importing other apps.

import {
  archiveFilesFromHeld,
  archiveFromHeld,
  type CityView,
  calendar,
  EMPTY_PATHS,
  Edits as EventEdits,
  Events,
  entriesOf,
  FileMaterials,
  type HeldRecord,
  HostLists,
  type Infer,
  IntakeGrants,
  type Item,
  Joins,
  latest,
  Marks,
  Materials,
  type Paths,
  parseHeld,
  Reviews,
  record,
  ref,
  retractPath,
  Seen,
  s,
  type Take,
  Takes,
  type TranscriptFile,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import type { MaterialChannel, MaterialItem, TapeQuote } from "./model.ts";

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

export interface MaterialsFolded {
  readonly resolve: (city: CityView) => {
    readonly channels: readonly MaterialChannel[];
    readonly archiveMaterials: readonly MaterialItem[];
    readonly ownPrivateMaterials: readonly MaterialItem[];
    readonly takesByItemId: ReadonlyMap<string, Take>;
  };
}

function isRelevantType(type: string): boolean {
  return (
    type.startsWith("ev/") ||
    type.startsWith("arc/") ||
    type === "tape/take" ||
    type === "sola/auto" ||
    type === "v02/link" ||
    type.startsWith("v02-ev/") ||
    type.startsWith("v02-arc/") ||
    type.startsWith("v02-tape/")
  );
}

export function formatClockMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const sRem = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(sRem).padStart(2, "0")}`;
}

/** Extracts speaker-labeled quotes from a `tape/take` and an optional parsed `TranscriptFile`. */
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
            timeLabel: formatClockMs(best.t),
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
            timeLabel: formatClockMs(mark.at),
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
        timeLabel: formatClockMs(seg.t),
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
        timeLabel: formatClockMs(mark.at),
        speaker: "重点标记",
        text: mark.text.trim(),
        marked: true,
      });
    }
  }

  return quotes;
}

/** Pure order-invariant fold unit over city archive + resident's private archive items. */
export function postMaterialsUnit(city: string): Unit<Paths<HeldRecord>, MaterialsFolded> {
  return {
    key: "post.materials",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "arc/*" },
      { to: city, type: "tape/take" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "arc/item" },
      { to: city, by: city, type: "tape/take" },
    ],
    settleMs: 32,
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isRelevantType(rec.header.type)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state): MaterialsFolded {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const realEvents = parseHeld(all, Events, city);
      const realJoins = parseHeld(all, Joins, city);
      const seen = parseHeld(all, Seen, city);
      const reviews = parseHeld(all, Reviews, city);
      const evEdits = parseHeld(all, EventEdits, city);
      const realHosts = parseHeld(all, HostLists, city);
      const grants = parseHeld(all, IntakeGrants, city);

      const events = v02.with(Events, realEvents);
      const joins = v02.with(Joins, realJoins);
      const hosts = v02.with(HostLists, realHosts);

      const rawItems = v02.with(Materials, parseHeld(all, Materials, city));
      const rawFiles = parseHeld(all, FileMaterials, city);
      const arcMarks = parseHeld(all, Marks, city);
      const arcEdits = parseHeld(all, ArcEdits, city);
      const arcSharers = parseHeld(all, ArcSharers, city);
      const arcChannels = parseHeld(all, ArcChannels, city);
      const arcConnects = parseHeld(all, ArcConnects, city);
      const realTakes = v02.with(Takes, parseHeld(all, Takes, city));

      const editByRef = new Map<string, Item<ArcEditVal>>();
      for (const ed of [...arcEdits].sort((a, b) => b.at - a.at)) {
        if (!editByRef.has(ed.key)) editByRef.set(ed.key, ed);
      }

      const sharerByRef = new Map<string, { by?: string | undefined; who?: string | undefined }>();
      for (const sh of [...arcSharers].sort((a, b) => b.at - a.at)) {
        if (!sharerByRef.has(sh.key)) sharerByRef.set(sh.key, sh.body.sharer);
      }

      const connectMap = new Map<string, { chan: string; to: string; off: boolean; at: number }>();
      for (const conn of [...arcConnects].sort((a, b) => b.at - a.at)) {
        const k = `${conn.body.chan}|${conn.body.to}`;
        if (!connectMap.has(k)) {
          connectMap.set(k, { chan: conn.body.chan, to: conn.body.to, off: conn.body.off === true, at: conn.at });
        }
      }
      const placedIntoChan = new Map<string, string>();
      for (const conn of connectMap.values()) {
        if (!conn.off && !placedIntoChan.has(conn.to)) {
          placedIntoChan.set(conn.to, conn.chan);
        }
      }

      return {
        resolve(cityView: CityView) {
          const cal = calendar(cityView, events, joins, seen, reviews, {
            edits: evEdits,
            hosts,
            links: v02.links,
            listedBefore: v02.listedBefore,
            grants,
          }).filter((e) => e.standing === "on");

          const eventTitleByRef = new Map<string, string>();
          const channels: MaterialChannel[] = [];

          for (const ev of cal) {
            eventTitleByRef.set(ev.ref, ev.body.title);
            channels.push({
              id: ev.ref,
              kind: "event",
              title: ev.body.title,
              at: ev.body.start,
            });
          }

          const topicTitleByRef = new Map<string, string>();
          for (const ch of arcChannels) {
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

          const resolveChannelInfo = (
            itemRef: string,
            rawEvent?: string,
          ): { channelRef?: string; channelTitle?: string; eventRef?: string } => {
            const evRef = rawEvent ? v02.here(rawEvent) : undefined;
            if (evRef) {
              const evTitle = eventTitleByRef.get(evRef);
              if (evTitle !== undefined) {
                return { channelRef: evRef, channelTitle: evTitle, eventRef: evRef };
              }
            }
            const connectedChan = placedIntoChan.get(itemRef);
            if (connectedChan) {
              const evTitle = eventTitleByRef.get(connectedChan);
              if (evTitle !== undefined) {
                return { channelRef: connectedChan, channelTitle: evTitle, eventRef: connectedChan };
              }
              const tpTitle = topicTitleByRef.get(connectedChan);
              if (tpTitle !== undefined) {
                return { channelRef: connectedChan, channelTitle: tpTitle };
              }
            }
            if (evRef) return { channelRef: evRef, eventRef: evRef };
            return {};
          };

          const archiveMaterials: MaterialItem[] = [];
          const takesByItemId = new Map<string, Take>();
          const residents = new Set(cityView.residents);

          const visibleFiles = archiveFilesFromHeld(all, cityView);
          for (const f of visibleFiles) {
            const itemRef = ref(f.by, f.key);
            const ed = editByRef.get(itemRef);
            const title = (ed && ed.by === f.by && ed.body.title !== undefined ? ed.body.title : f.body.title).trim();
            const about = (ed && ed.by === f.by && ed.body.body !== undefined ? ed.body.body : (f.body.about ?? "")).trim();
            const chanInfo = resolveChannelInfo(itemRef, f.body.event);
            const isImg = f.body.kind === "image";
            const cid = isImg ? f.body.file.cid : f.body.cover?.cid;
            const mime = isImg ? f.body.file.type : f.body.cover?.type;
            const auth = resolveAuthor(f.by, itemRef, f.body.sharer);

            archiveMaterials.push({
              id: `arc:${itemRef}`,
              ref: itemRef,
              source: "archive",
              kind: isImg ? "image" : "file",
              title: title || (isImg ? "活动配图" : (f.body.file.name ?? "文档")),
              excerpt: about || title,
              ...(cid ? { cid } : {}),
              ...(mime ? { mime } : {}),
              ...auth,
              ...chanInfo,
              at: f.at,
            });
          }

          const publicTakeKeys = new Set<string>();
          for (const take of realTakes) {
            if (!take.archived && !residents.has(take.by)) continue;
            const takeRef = ref(take.by, take.key);
            publicTakeKeys.add(`tape-${take.key}`);
            const itemId = `arc:${takeRef}`;
            takesByItemId.set(itemId, take);

            const chanInfo = resolveChannelInfo(takeRef, take.body.event);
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
              title: take.body.title.trim() || "现场录音",
              excerpt:
                inlineQuotes[0]?.text ?? (durMs > 0 ? `时长 ${formatClockMs(durMs)} · 可展开读取逐句转写` : "可展开读取逐句转写与重点标记"),
              authorDid: take.by,
              ...chanInfo,
              at: take.at,
              ...(take.body.text?.file ? { tapeTextCid: take.body.text.file } : {}),
              ...(wave ? { tapeWave: wave } : {}),
              ...(inlineQuotes.length > 0 ? { inlineQuotes } : {}),
            });
          }

          const visibleItems = archiveFromHeld(all, cityView, v02);
          for (const item of visibleItems) {
            if (item.key.startsWith("tape-") && publicTakeKeys.has(item.key)) continue;
            const itemRef = ref(item.by, item.key);
            const ed = editByRef.get(itemRef);
            const title = (ed && ed.by === item.by && ed.body.title !== undefined ? ed.body.title : item.body.title).trim();
            const chanInfo = resolveChannelInfo(itemRef, item.body.event);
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
                ...(item.body.pic?.cid ? { cid: item.body.pic.cid, mime: item.body.pic.type } : {}),
                ...auth,
                ...chanInfo,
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
                ...chanInfo,
                at: item.at,
              });
            }
          }

          archiveMaterials.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          // Resident's own private (`private: true` or `mine`) archive items
          const ownPrivateMaterials: MaterialItem[] = [];
          const me = cityView.me;
          if (me) {
            const latestOwnMark = new Map<string, string>();
            for (const m of [...arcMarks].filter((x) => x.by === me).sort((a, b) => b.at - a.at)) {
              if (!latestOwnMark.has(m.key)) latestOwnMark.set(m.key, m.body.to);
            }

            for (const f of rawFiles) {
              if (f.by !== me) continue;
              const itemRef = ref(f.by, f.key);
              const markState = latestOwnMark.get(itemRef);
              if (markState === "drop") continue;
              if (!((f.body.private === true && markState !== "open") || markState === "mine")) continue;
              const isImg = f.body.kind === "image";
              const cid = isImg ? f.body.file.cid : f.body.cover?.cid;
              const mime = isImg ? f.body.file.type : f.body.cover?.type;
              ownPrivateMaterials.push({
                id: `pod:priv:${itemRef}`,
                ref: itemRef,
                source: "pod",
                kind: isImg ? "image" : "file",
                title: f.body.title.trim() || "私人图片素材",
                excerpt: (f.body.about ?? "").trim() || "不公开档案原件",
                ...(cid ? { cid } : {}),
                ...(mime ? { mime } : {}),
                authorDid: me,
                badge: "私密",
                at: f.at,
              });
            }

            for (const item of rawItems) {
              if (item.by !== me) continue;
              const itemRef = ref(item.by, item.key);
              const markState = latestOwnMark.get(itemRef);
              if (markState === "drop") continue;
              if (!((item.body.private === true && markState !== "open") || markState === "mine")) continue;
              const fullText = (item.body.text ?? item.body.about ?? "").trim();
              ownPrivateMaterials.push({
                id: `pod:priv:${itemRef}`,
                ref: itemRef,
                source: "pod",
                kind: item.body.kind === "link" ? "link" : "text",
                title: item.body.title.trim() || "私人手记",
                excerpt: fullText.slice(0, 220) || (item.body.url ?? "不公开档案原件"),
                ...(fullText ? { fullText } : {}),
                ...(item.body.url ? { url: item.body.url } : {}),
                ...(item.body.pic?.cid ? { cid: item.body.pic.cid, mime: item.body.pic.type } : {}),
                authorDid: me,
                badge: "私密",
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
