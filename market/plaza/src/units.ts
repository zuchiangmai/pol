import {
  ARCHIVE_TEXT_LIMIT,
  type ArchiveMaterialItem,
  archiveFromHeld,
  archiveMaterialsUnit,
  blobSchema,
  type Card,
  type CardAvatar,
  Cards,
  type CityView,
  CREATOR_ROLE_LABELS,
  type CreatorCredits,
  calendarFromHeld,
  compareCid,
  type DeckArticleRef,
  type DomainCalendarSnap,
  EMPTY_PATHS,
  type EventConnectionCandidate,
  entriesOf,
  type FileMaterial,
  FileMaterials,
  formatLiveReportSummary,
  GARDEN_REVOKE_TYPE,
  type GardenSiteRouteInfo,
  type Happening,
  type HeldRecord,
  Hidden,
  handlesOf,
  type Infer,
  type Item,
  inspectGardenSiteRoutes,
  isArchiveText,
  isManuscript,
  isSource,
  LiveReports,
  type LiveReportViewSummary,
  latest,
  liveReportArchiveKey,
  type Manuscript,
  Marks,
  type Material,
  Names,
  normalizeLegacyCompilerRole,
  Pages,
  type Paths,
  parseHeld,
  type RecordType,
  recapBlockId,
  record,
  recordCodeMap,
  ref,
  resolveCityDid,
  resolveEffectiveEventRef,
  retractPath,
  revokedAtOf,
  SEAT_STEP_TYPES,
  SITE_NAME,
  type SitePage,
  type Source,
  s,
  seasonRefsFromHeld,
  seatDid,
  seatKey,
  seatOfDid,
  seatOffice,
  seatsOf,
  type Take,
  Takes,
  type Unit,
  type V02Archive,
  type V02Links,
  v02FromHeld,
} from "@pol/app-kit";
import type { PlazaWork, PlazaWorkPhoto, ResidentAvatar } from "./model.ts";
import type { ShowChoice } from "./records.ts";
import { asWork, enrichPlazaWorkRouting, materialWorks, type PlazaSiteRoutingContext, type WorkArticle } from "./works.ts";

export const CITY_CARD_TYPE = "pol/city";
export const CITY_CARD_KEY = "card";

export type PlazaCard = Card;
export type PlazaSitePage = SitePage & { readonly home?: boolean | undefined };

const PlazaIndexBody = s.object({
  kind: s.optional(s.oneOf("garden", "static")),
  root: s.optional(s.string(16)),
  off: s.optional(s.boolean()),
});
export type PlazaIndex = Infer<typeof PlazaIndexBody>;
const PlazaIndexes = record("site/index", PlazaIndexBody);

export function toResidentAvatar(raw: CardAvatar | undefined): ResidentAvatar | undefined {
  if (!raw) return undefined;
  if ("style" in raw) return { kind: "art", style: raw.style, seed: raw.seed };
  const hash = raw.file.hash;
  const mime = raw.file.mime;
  if (typeof hash !== "string" || hash === "" || typeof mime !== "string" || mime === "") return undefined;
  return { kind: "file", cid: hash, mime };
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
  body: s.optional(s.string(ARCHIVE_TEXT_LIMIT)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
});
type PlazaArcEdit = Infer<typeof ArcEditBody>;
const PlazaArcEdits = record("arc/edit", ArcEditBody);

export interface ArchiveDomainSnap {
  readonly read: boolean;
  readonly chans: ReadonlyMap<
    string,
    {
      readonly id: string;
      readonly ref: string;
      readonly kind: "channel" | "set" | "event";
    }
  >;
  readonly blocks: ReadonlyMap<
    string,
    CreatorCredits & {
      readonly articleCredits?: ReadonlyMap<
        string,
        WorkArticle & {
          readonly file?: string;
          readonly by?: string;
          readonly key?: string;
          readonly about?: string;
          readonly size?: number;
        }
      >;
      readonly publication?: unknown;
      readonly missingEvent?: boolean;
      readonly articles?: ReadonlyMap<string, Manuscript>;
      readonly may?: { readonly see: boolean };
      readonly waiting?: boolean;
      readonly id: string;
      readonly ref: string;
      readonly by: string;
      readonly at: number;
      readonly kind: "text" | "link" | "image" | "video" | "file" | "audio" | "deck" | "report" | "recap" | "article" | "replay";
      readonly workKind?: string;
      readonly deckRef?: string;
      readonly from?: readonly string[];
      readonly title: string;
      readonly body: string;
      readonly url: string;
      readonly pic: string;
      readonly picType: string;
      readonly desc: string;
      readonly site: string;
      readonly w: number;
      readonly h: number;
      readonly take: string;
      readonly report?: string;
      readonly dur: number;
      readonly files?: readonly { readonly file: string; readonly size: number; readonly type: string; readonly name: string }[];
      readonly pages?: number;
      readonly event?: string;
      readonly in: readonly { readonly chan: string; readonly at: number }[];
      readonly state: "open" | "hide" | "drop";
      readonly private: boolean;
      readonly pending: boolean;
      readonly archived?: boolean;
    }
  >;
  readonly tapes: ReadonlyMap<
    string,
    {
      readonly id: string;
      readonly by: string;
      readonly event: string;
      readonly at: number;
      readonly dur: number;
      readonly parts: readonly {
        readonly n: number;
        readonly file: string;
        readonly size: number;
        readonly t0: number;
        readonly dur: number;
        readonly mime: string;
        readonly lv: string;
      }[];
      readonly names: ReadonlyMap<string, string>;
      readonly archived?: boolean;
    }
  >;
  readonly reports?: ReadonlyMap<
    string,
    {
      readonly id: string;
      readonly by: string;
      readonly event: string;
      readonly title: string;
      readonly about: string;
      readonly archivedAt: number;
      readonly people: number;
      readonly says: number;
      readonly undecided: number;
      readonly agree: string;
      readonly views: readonly LiveReportViewSummary[];
    }
  >;
}

export function domainArchiveOf(domainArchive: unknown): Source<ArchiveDomainSnap> | undefined {
  if (domainArchive === null || typeof domainArchive !== "object") return undefined;
  const candidate = (domainArchive as { readonly archive?: unknown }).archive;
  return isSource(candidate) ? (candidate as Source<ArchiveDomainSnap>) : undefined;
}

interface ProjectedArchive {
  readonly works: readonly PlazaWork[];
  readonly archive: readonly Item<Material>[];
  readonly files: readonly Item<FileMaterial>[];
  readonly decks: readonly Item<DeckMaterial>[];
  readonly takes: readonly Take[];
}

function splitKey(fullRef: string, by: string, fallback: string): string {
  if (fullRef.startsWith(`${by}~`)) return fullRef.slice(by.length + 1);
  const tilde = fullRef.indexOf("~");
  return tilde >= 0 ? fullRef.slice(tilde + 1) : fallback;
}

export function projectDomainArchive(
  arc: ArchiveDomainSnap,
  city: CityView,
  links: V02Links,
  routing?: PlazaSiteRoutingContext,
): ProjectedArchive {
  const visibleBlockIds: string[] = [];
  for (const b of arc.blocks.values()) {
    if (b.private || b.state !== "open" || b.waiting || b.may?.see === false || b.pending) continue;
    visibleBlockIds.push(b.id);
  }
  const blockCodes = routing?.blockCodes ?? recordCodeMap(visibleBlockIds);
  const sharedRouting: PlazaSiteRoutingContext = routing ? { ...routing, cityView: city, blockCodes } : { cityView: city, blockCodes };
  const eventRefByChanId = new Map<string, string>();
  for (const ch of arc.chans.values()) {
    if (ch.kind === "event") eventRefByChanId.set(ch.id, ch.ref);
  }

  const eventRefOfBlock = (b: ArchiveDomainSnap["blocks"] extends ReadonlyMap<string, infer B> ? B : never): string | undefined => {
    if (b.missingEvent) return undefined;
    if (b.event) {
      const direct = eventRefByChanId.get(b.event);
      if (direct !== undefined) return direct;
    }
    let bestRef: string | undefined;
    let bestAt = -1;
    for (const conn of b.in) {
      const evRef = eventRefByChanId.get(conn.chan);
      if (evRef === undefined) continue;
      if (conn.at > bestAt || (conn.at === bestAt && (bestRef === undefined || evRef < bestRef))) {
        bestAt = conn.at;
        bestRef = evRef;
      }
    }
    return bestRef;
  };

  const works: PlazaWork[] = [];
  const archive: Item<Material>[] = [];
  const files: Item<FileMaterial>[] = [];
  const decks: Item<DeckMaterial>[] = [];
  const audioByTake = new Map<string, { readonly title: string; readonly at: number; readonly event?: string }>();
  const photoById = new Map<string, PlazaWorkPhoto>();
  const photosByEvent = new Map<string, PlazaWorkPhoto[]>();
  const splitDeckRefs = new Set<string>();
  const deckRefCounts = new Map<string, number>();

  for (const b of arc.blocks.values()) {
    if (b.private || b.state !== "open" || b.waiting || b.may?.see === false || b.pending) continue;
    if (b.kind === "image" && b.pic !== "" && b.picType.startsWith("image/")) {
      const photo: PlazaWorkPhoto = {
        id: b.id,
        cid: b.pic,
        mime: b.picType,
        ...(b.w > 0 ? { w: b.w } : {}),
        ...(b.h > 0 ? { h: b.h } : {}),
      };
      photoById.set(b.id, photo);
      photoById.set(b.ref, photo);
      const ev = eventRefOfBlock(b);
      if (ev) {
        const list = photosByEvent.get(ev);
        if (list) {
          if (!list.some((p) => p.id === b.id)) list.push(photo);
        } else {
          photosByEvent.set(ev, [photo]);
        }
      }
      continue;
    }
    const isSplitRecap =
      b.kind === "recap" || b.workKind === "recap" || (b.kind === "article" && b.workKind !== "article" && Boolean(b.articleCredits?.size));
    if (isSplitRecap) {
      const dRef = b.deckRef ?? (b.ref.startsWith("deck:") ? b.ref.slice(5) : undefined);
      if (dRef) {
        splitDeckRefs.add(dRef);
        deckRefCounts.set(dRef, (deckRefCounts.get(dRef) ?? 0) + 1);
      }
    }
  }

  for (const b of arc.blocks.values()) {
    if (b.private || b.state !== "open" || b.waiting || b.may?.see === false) continue;
    const event = eventRefOfBlock(b);
    const key = splitKey(b.ref, b.by, b.id);
    const archivedFlag = b.archived === true ? { archived: true as const } : {};
    const isStandaloneArticle =
      b.workKind === "article" ||
      b.ref.startsWith("article:") ||
      (b.kind === "article" && b.workKind !== "recap" && event === undefined && !b.ref.startsWith("deck:"));
    const isStandaloneRecap =
      !isStandaloneArticle && (b.kind === "recap" || b.workKind === "recap" || (b.kind === "article" && Boolean(b.articleCredits?.size)));
    const isLegacyDeckRecap = b.kind === "deck" && b.workKind !== "replay" && !splitDeckRefs.has(b.ref) && Boolean(b.articleCredits?.size);
    const isWrittenWork = (isStandaloneArticle && Boolean(b.articleCredits?.size)) || isStandaloneRecap || isLegacyDeckRecap;

    if (!b.pending && !b.missingEvent && (b.kind === "image" || b.kind === "video" || isWrittenWork)) {
      const file = b.kind === "video" ? b.files?.[0] : undefined;
      const slideFile = isWrittenWork ? b.files?.[0] : undefined;
      const editions: WorkArticle[] = [];
      for (const [editionKey, credit] of b.articleCredits ?? []) {
        if (credit.pending) continue;
        const article = b.articles?.get(editionKey);
        if (article && isLegacyDeckRecap && !isManuscript(article)) continue;
        const cid = credit.cid ?? credit.file;
        const editionCreator = credit.creator?.map((c) => {
          const normalized = normalizeLegacyCompilerRole(c.roleName);
          return normalized && normalized !== c.roleName ? { ...c, roleName: normalized } : c;
        });
        editions.push({
          ...credit,
          ...(editionCreator ? { creator: editionCreator } : {}),
          ...(cid ? { cid } : {}),
          ...(article?.title ? { title: article.title } : {}),
        });
      }
      const inheritedCreator =
        isStandaloneRecap || isLegacyDeckRecap
          ? b.creator?.map((c) => {
              if (!c.roleName) return { ...c, roleName: CREATOR_ROLE_LABELS.speaker };
              const normalized = normalizeLegacyCompilerRole(c.roleName);
              return normalized && normalized !== c.roleName ? { ...c, roleName: normalized } : c;
            })
          : b.creator;
      const rawDeckRef =
        isStandaloneRecap || isStandaloneArticle ? (b.deckRef ?? (b.ref.startsWith("deck:") ? b.ref.slice(5) : undefined)) : undefined;
      const useLegacyDeckRef = Boolean(rawDeckRef && (!b.ref.startsWith("work:") || (deckRefCounts.get(rawDeckRef) ?? 0) <= 1));
      const workRef = useLegacyDeckRef && rawDeckRef ? rawDeckRef : b.ref;
      const workBlockId = useLegacyDeckRef && rawDeckRef ? recapBlockId(rawDeckRef) : b.id;

      const resolvedPhotos: PlazaWorkPhoto[] = [];
      if (isWrittenWork) {
        const seenPhotoIds = new Set<string>();
        const pushPhoto = (photo: PlazaWorkPhoto | undefined) => {
          if (!photo || seenPhotoIds.has(photo.id)) return;
          seenPhotoIds.add(photo.id);
          resolvedPhotos.push(photo);
        };
        for (const fromId of b.from ?? []) pushPhoto(photoById.get(fromId));
        if (event) {
          for (const photo of photosByEvent.get(event) ?? []) pushPhoto(photo);
        }
      }

      const slides =
        slideFile?.file && slideFile.type
          ? { cid: slideFile.file, mime: slideFile.type, size: slideFile.size, pages: b.pages ?? 0 }
          : undefined;

      const work = asWork(
        {
          ref: workRef,
          kind: b.kind,
          workKind: isStandaloneArticle ? "article" : isStandaloneRecap || isLegacyDeckRecap ? "recap" : b.kind,
          title: b.title,
          at: b.at,
          ...(event ? { eventRef: event } : {}),
          ...(inheritedCreator ? { creator: inheritedCreator } : {}),
          ...(b.creditText ? { creditText: b.creditText } : {}),
          cid: file?.file ?? b.pic,
          mime: file?.type ?? b.picType,
          posterCid: b.pic,
          posterMime: b.picType,
          width: b.w,
          height: b.h,
          durationMs: b.dur,
          ...(file?.size !== undefined ? { size: file.size } : {}),
          ...(slides ? { slides } : {}),
          ...(resolvedPhotos.length > 0 ? { photos: resolvedPhotos } : {}),
        },
        editions,
        workBlockId,
      );
      if (work) {
        let synthArticleItem: ArchiveMaterialItem | undefined;
        if (work.kind === "article" && !b.publication && editions.length > 0) {
          const deckArticles: DeckArticleRef[] = [];
          for (const [editionKey, credit] of b.articleCredits ?? []) {
            if (credit.pending) continue;
            const cid = (credit.cid ?? credit.file ?? "").trim();
            if (!cid) continue;
            const hydrated = b.articles?.get(editionKey);
            deckArticles.push({
              by: credit.by ?? b.by,
              key: credit.key ?? editionKey,
              lang: credit.language ?? credit.lang,
              cid,
              size: typeof credit.size === "number" && credit.size > 0 ? credit.size : 1,
              ...(hydrated?.title || credit.title ? { title: hydrated?.title ?? credit.title } : {}),
              ...(credit.about ? { about: credit.about } : {}),
              ...(credit.at !== undefined ? { at: credit.at } : {}),
              ...(credit.creator ? { creator: credit.creator } : {}),
              ...(credit.creditText ? { creditText: credit.creditText } : {}),
              ...(credit.contributor ? { contributor: credit.contributor } : {}),
              ...(credit.translator ? { translator: credit.translator } : {}),
              ...(credit.agent ? { agent: credit.agent } : {}),
              ...(credit.creditsCleared ? { creditsCleared: true } : {}),
            });
          }
          if (deckArticles.length > 0) {
            synthArticleItem = {
              id: `archive:${workRef}`,
              ref: workRef,
              source: "archive",
              kind: "text",
              workKind: "article",
              title: b.title,
              excerpt: b.body,
              tags: [],
              at: b.at,
              ...(deckArticles[0]?.cid ? { fileCid: deckArticles[0].cid } : {}),
              origin: {
                by: b.by,
                key: splitKey(b.ref, b.by, b.id),
                type: "arc/article",
                blockRef: workRef,
              },
              article: {
                kind: "article",
                workKey: workRef,
                pages: b.pages ?? 0,
                articles: deckArticles,
              },
              ...(b.creator ? { creator: b.creator } : {}),
              ...(b.creditText ? { creditText: b.creditText } : {}),
              ...(b.contributor ? { contributor: b.contributor } : {}),
              ...(b.translator ? { translator: b.translator } : {}),
              ...(b.agent ? { agent: b.agent } : {}),
            };
          }
        }
        works.push(enrichPlazaWorkRouting(work, synthArticleItem, sharedRouting));
      }
    }
    if (isStandaloneArticle || isStandaloneRecap) continue;
    if (b.kind === "audio") {
      if (b.take !== "") {
        const cleanTitle = b.title === "录音" ? "" : b.title;
        const hasTakeLead = /^(?:recording|录音)\s*[·•:-]\s*/i.test(cleanTitle);
        audioByTake.set(b.take, {
          title: hasTakeLead ? "" : cleanTitle,
          at: b.at,
          ...(event !== undefined ? { event } : {}),
        });
        if (hasTakeLead) {
          archive.push({
            cid: b.id,
            by: b.by,
            key,
            at: b.at,
            to: city.did,
            pending: b.pending,
            ...archivedFlag,
            body: {
              kind: "audio",
              title: cleanTitle,
              ...(event !== undefined ? { event } : {}),
            },
          });
        }
      }
      continue;
    }

    if (b.kind === "image") {
      files.push({
        cid: b.id,
        by: b.by,
        key,
        at: b.at,
        to: city.did,
        pending: b.pending,
        ...archivedFlag,
        body: {
          kind: "image",
          title: b.title,
          ...(b.body !== "" ? { about: b.body } : {}),
          file: { cid: b.pic, type: b.picType, size: 0 },
          ...(b.w > 0 ? { w: b.w } : {}),
          ...(b.h > 0 ? { h: b.h } : {}),
          ...(event !== undefined ? { event } : {}),
        },
      });
      continue;
    }

    if (b.kind === "file" || b.kind === "video") {
      const f = b.files?.[0];
      files.push({
        cid: b.id,
        by: b.by,
        key,
        at: b.at,
        to: city.did,
        pending: b.pending,
        ...archivedFlag,
        body: {
          kind: b.kind,
          title: b.title,
          ...(b.body !== "" ? { about: b.body } : {}),
          file: {
            cid: f?.file ?? "",
            type: f?.type ?? "",
            size: f?.size ?? 0,
            ...(f?.name ? { name: f.name } : {}),
          },
          ...(b.w > 0 ? { w: b.w } : {}),
          ...(b.h > 0 ? { h: b.h } : {}),
          ...(b.dur > 0 ? { dur: b.dur } : {}),
          ...(b.pages !== undefined && b.pages > 0 ? { pages: b.pages } : {}),
          ...(b.pic !== "" ? { cover: { cid: b.pic, type: b.picType, size: 0, w: b.w, h: b.h } } : {}),
          ...(event !== undefined ? { event } : {}),
        },
      });
      continue;
    }

    if (b.kind === "deck" || b.kind === "replay") {
      decks.push({
        cid: b.id,
        by: b.by,
        key,
        at: b.at,
        to: city.did,
        pending: b.pending,
        ...archivedFlag,
        body: {
          title: b.title,
          pages: b.pages ?? 0,
          ...(b.pic !== "" ? { cover: { cid: b.pic, type: b.picType, size: 0, w: b.w, h: b.h } } : {}),
          ...(event !== undefined ? { event } : {}),
        },
      });
      continue;
    }

    if (b.kind === "link") {
      archive.push({
        cid: b.id,
        by: b.by,
        key,
        at: b.at,
        to: city.did,
        pending: b.pending,
        ...archivedFlag,
        body: {
          kind: "link",
          title: b.title,
          ...(b.url !== "" ? { url: b.url } : {}),
          ...(b.body !== "" ? { about: b.body } : {}),
          ...(b.desc !== "" ? { desc: b.desc } : {}),
          ...(b.site !== "" ? { site: b.site } : {}),
          ...(event !== undefined ? { event } : {}),
        },
      });
      continue;
    }

    if (b.kind === "report") {
      const rep = b.report ? arc.reports?.get(b.report) : undefined;
      const text = rep
        ? formatLiveReportSummary({
            title: rep.title,
            ...(rep.about !== "" ? { about: rep.about } : {}),
            people: rep.people,
            says: rep.says,
            ...(rep.agree !== "" ? { agree: rep.agree } : {}),
            ...(rep.views.length > 0 ? { views: rep.views } : {}),
          })
        : b.desc;
      archive.push({
        cid: b.id,
        by: b.by,
        key,
        at: b.at,
        to: city.did,
        pending: b.pending,
        ...archivedFlag,
        body: {
          kind: "text",
          title: b.title,
          ...(text !== "" ? { text } : {}),
          ...(event !== undefined ? { event } : {}),
        },
      });
      continue;
    }

    archive.push({
      cid: b.id,
      by: b.by,
      key,
      at: b.at,
      to: city.did,
      pending: b.pending,
      ...archivedFlag,
      body: {
        kind: isArchiveText(b.kind) ? b.kind : "text",
        title: b.title,
        ...(b.body !== "" ? { text: b.body } : {}),
        ...(event !== undefined ? { event } : {}),
      },
    });
  }

  const residents = new Set(city.residents);
  const takes: Take[] = [];
  for (const t of arc.tapes.values()) {
    if (t.archived !== true && !residents.has(links.did(t.by))) continue;
    const key = splitKey(t.id, t.by, t.id);
    const audio = audioByTake.get(t.id);
    const speakers = [...t.names.entries()].map(([sp, name]) => ({ sp, name }));
    takes.push({
      cid: t.id,
      by: t.by,
      key,
      at: audio?.at ?? t.at,
      to: city.did,
      pending: false,
      ...(t.archived === true ? { archived: true as const } : {}),
      body: {
        event: audio?.event ?? t.event,
        title: audio?.title ?? "",
        start: t.at,
        ...(t.dur > 0 ? { end: t.at + t.dur } : {}),
        parts: t.parts,
        ...(speakers.length > 0 ? { speakers } : {}),
      },
    });
  }

  return { archive, files, decks, takes, works };
}

function withCalendarV02(v02: V02Archive, sharedCalendar?: DomainCalendarSnap): V02Archive {
  const hereEvent = sharedCalendar?.hereEvent;
  if (!hereEvent) return v02;
  return {
    ...v02,
    here: (raw) => hereEvent(v02.here(raw)),
  };
}

interface EventAttributionContext {
  readonly connectedEvents: ReadonlyMap<string, readonly EventConnectionCandidate[]>;
  readonly validEvents: ReadonlySet<string>;
  readonly seasonRefs: ReadonlySet<string>;
}

function connectedEventCandidatesMap(connects: readonly Item<PlazaConnect>[], v02: V02Archive): Map<string, EventConnectionCandidate[]> {
  const active = new Map<string, { readonly chan: string; readonly to: string; readonly by: string; readonly at: number }>();
  const chronological = [...connects].sort((a, b) => a.at - b.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));
  for (const c of chronological) {
    const chan = v02.here(c.body.chan);
    const to = v02.here(c.body.to);
    const k = `${chan}|${to}`;
    if (c.body.off === true) active.delete(k);
    else active.set(k, { chan, to, by: v02.links.did(c.by), at: c.at });
  }
  const byTarget = new Map<string, EventConnectionCandidate[]>();
  for (const conn of active.values()) {
    const cand: EventConnectionCandidate = { chan: conn.chan, by: conn.by, at: conn.at };
    const list = byTarget.get(conn.to);
    if (list) list.push(cand);
    else byTarget.set(conn.to, [cand]);
  }
  return byTarget;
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
  attribution?: EventAttributionContext,
): Item<T>[] {
  const coordinators = new Set(city.holders.coordinator);
  const mapped = merged.map((f): Item<T> => {
    const itemRef = ref(f.by, f.key);
    const was = f.body.event;
    const directEventRef = was !== undefined ? v02.here(was) : undefined;
    const event = attribution
      ? resolveEffectiveEventRef({
          directEventRef,
          itemBy: v02.links.did(f.by),
          validEvents: attribution.validEvents,
          seasonRefs: attribution.seasonRefs,
          coordinators,
          cityDid: city.did,
          connections: attribution.connectedEvents.get(itemRef) ?? [],
        }).eventRef
      : directEventRef;
    return event === undefined || event === was ? f : { ...f, body: { ...f.body, event } };
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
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
  attribution?: EventAttributionContext,
  edits?: ReadonlyMap<string, Item<PlazaArcEdit>>,
): Item<FileMaterial>[] {
  const real = parseHeld(held, FileMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  return filterVisibleArc(v02.with(FileMaterials, real), hidden, marks, city, v02, attribution).map((f) => {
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
  attribution?: EventAttributionContext,
): Item<DeckMaterial>[] {
  const real = parseHeld(held, DeckMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  return filterVisibleArc(v02.with(DeckMaterials, real), hidden, marks, city, v02, attribution);
}

function itemsWithConnectsAndEdits(
  held: readonly HeldRecord[],
  city: CityView,
  v02: V02Archive,
  attribution: EventAttributionContext,
  edits: ReadonlyMap<string, Item<PlazaArcEdit>>,
  sharedCalendar?: DomainCalendarSnap,
): Item<Material>[] {
  const cal = sharedCalendar ? sharedCalendar.happenings : calendarFromHeld(held, city, v02);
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
        kind: "text",
        title: title.trim() || "现场讨论",
        text: formatLiveReportSummary({ ...rep.body, ...(about !== undefined ? { about } : {}) }),
        event: evRef,
      },
    });
  }

  const baseItems = archiveFromHeld(held, city, v02)
    .filter((it) => !(it.key.startsWith("live-") && synthReportKeys.has(it.key)))
    .map((it) => {
      const itemRef = ref(it.by, it.key);
      const directEventRef = it.body.event !== undefined ? v02.here(it.body.event) : undefined;
      const event = resolveEffectiveEventRef({
        directEventRef,
        itemBy: v02.links.did(it.by),
        validEvents: attribution.validEvents,
        seasonRefs: attribution.seasonRefs,
        coordinators,
        cityDid: city.did,
        connections: attribution.connectedEvents.get(itemRef) ?? [],
      }).eventRef;
      const ed = edits.get(itemRef);
      const sameAuthor = ed !== undefined && v02.links.did(ed.by) === v02.links.did(it.by);
      const title = sameAuthor && ed.body.title !== undefined && ed.body.title.trim() !== "" ? ed.body.title : it.body.title;
      const text = sameAuthor && it.body.kind !== "link" && ed.body.body !== undefined ? ed.body.body : it.body.text;
      const about = sameAuthor && it.body.kind === "link" && ed.body.body !== undefined ? ed.body.body : it.body.about;
      const desc = sameAuthor && ed.body.desc !== undefined ? ed.body.desc : it.body.desc;
      const site = sameAuthor && ed.body.site !== undefined ? ed.body.site : it.body.site;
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

function takesWithV02(held: readonly HeldRecord[], city: CityView, v02: V02Archive, attribution?: EventAttributionContext): Take[] {
  const residents = new Set(city.residents);
  const coordinators = new Set(city.holders.coordinator);
  const real = parseHeld(held, Takes, city.did).filter((t) => residents.has(v02.links.did(t.by)));
  return v02.with(Takes, real).map((t): Take => {
    const directEventRef = t.body.event ? v02.here(t.body.event) : undefined;
    const connections = attribution
      ? [...(attribution.connectedEvents.get(`${t.by}~tape-${t.key}`) ?? []), ...(attribution.connectedEvents.get(ref(t.by, t.key)) ?? [])]
      : [];
    const resolved = attribution
      ? resolveEffectiveEventRef({
          directEventRef,
          itemBy: v02.links.did(t.by),
          validEvents: attribution.validEvents,
          seasonRefs: attribution.seasonRefs,
          coordinators,
          cityDid: city.did,
          connections,
        }).eventRef
      : directEventRef;
    const event = resolved ?? t.body.event;
    return event === t.body.event ? t : { ...t, body: { ...t.body, event } };
  });
}

interface PlazaSlice {
  readonly works: (
    city: CityView,
    calendar: DomainCalendarSnap,
    files: readonly Item<FileMaterial>[],
    decks: readonly Item<DeckMaterial>[],
  ) => readonly PlazaWork[];
  readonly routing: (city: CityView) => PlazaSiteRoutingContext;
  readonly cityName: string | undefined;
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly archive: (city: CityView, sharedCalendar?: DomainCalendarSnap) => readonly Item<Material>[];
  readonly files: (city: CityView, sharedCalendar?: DomainCalendarSnap) => readonly Item<FileMaterial>[];
  readonly decks: (city: CityView, sharedCalendar?: DomainCalendarSnap) => readonly Item<DeckMaterial>[];
  readonly takes: (city: CityView, sharedCalendar?: DomainCalendarSnap) => readonly Take[];
  readonly shows: readonly Item<ShowChoice>[];
  readonly cards: readonly Item<PlazaCard>[];
  readonly indexes: readonly Item<PlazaIndex>[];
  readonly pages: readonly Item<PlazaSitePage>[];
  readonly names: ReadonlyMap<string, string>;
  readonly links: V02Links;
}

interface PlazaUnitOptions {
  readonly includeEvents?: boolean;
  readonly includeArchive?: boolean;
}

const ZU_INVITE_TYPE = "zu/invite";
const RELEVANT_BASE = new Set([
  "plaza/show",
  "v02/link",
  "garden/name",
  GARDEN_REVOKE_TYPE,
  ZU_INVITE_TYPE,
  CITY_CARD_TYPE,
  ...SEAT_STEP_TYPES,
]);
const RELEVANT_EVENTS = new Set(["sola/auto", "sola/account"]);

function isValueMapRecord(x: unknown): x is Readonly<Record<string, unknown>> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

function buildPlazaSiteRouting(all: readonly HeldRecord[], city: string, view: CityView, v02: V02Archive): PlazaSiteRoutingContext {
  const office = seatOffice(view);
  const seats = seatsOf(all, city, office);
  const revoked = revokedAtOf(all, city, office);
  const handles = handlesOf(all, city, seats, office);
  const resolveDid = (did: string): string => resolveCityDid(view, seats.did(v02.links.did(did)));

  const ownIndexByDid = new Map<string, { readonly body: Readonly<Record<string, unknown>>; readonly at: number }>();
  const seatIndexByCid = new Map<string, { readonly body: Readonly<Record<string, unknown>>; readonly at: number }>();
  const v02IndexByDid = new Map<string, { readonly body: Readonly<Record<string, unknown>>; readonly at: number }>();
  const hasCardByDid = new Set<string>();
  const pagesByDid = new Map<
    string,
    Map<string, { readonly key: string; readonly slug?: string; readonly title?: string; readonly home?: boolean; readonly at: number }>
  >();
  const curationsByDid = new Map<
    string,
    Map<string, { readonly key: string; readonly title?: string; readonly slug?: string; readonly enabled?: boolean; readonly at: number }>
  >();
  const worksByDid = new Map<
    string,
    Map<
      string,
      {
        readonly workRef: string;
        readonly slug?: string;
        readonly tags?: readonly string[];
        readonly hidden?: boolean;
        readonly at: number;
      }
    >
  >();

  for (const r of all) {
    if (r.header.to !== city || r.header.body === null || !isValueMapRecord(r.body)) continue;
    const at = Number(r.header.at);
    if (r.header.type === "site/index") {
      if (r.header.by === city && isValueMapRecord(r.body.v02)) {
        const oldBy = typeof r.body.v02.by === "string" ? r.body.v02.by : "";
        const oldKey = typeof r.body.v02.key === "string" ? r.body.v02.key : "";
        const oldAt = typeof r.body.v02.at === "number" ? r.body.v02.at : 0;
        if (!/^[0-9a-f]{64}$/.test(oldBy) || oldKey !== "site") continue;
        const standInDid = `did:v02:${oldBy}`;
        if ((revoked.get(standInDid) ?? -1) >= 0) continue;
        const mapped = resolveDid(standInDid);
        const prev = v02IndexByDid.get(mapped);
        if (!prev || oldAt > prev.at) v02IndexByDid.set(mapped, { body: r.body, at: oldAt });
        continue;
      }
      if (r.header.key === "site") {
        const signer = r.header.by;
        const canonical = resolveDid(signer);
        const rev = Math.max(revoked.get(signer) ?? -1, revoked.get(canonical) ?? -1);
        if (rev >= 0 && at <= rev) continue;
        const prev = ownIndexByDid.get(canonical);
        if (!prev || at > prev.at) ownIndexByDid.set(canonical, { body: r.body, at });
        continue;
      }
      for (const s of seats.list) {
        if (r.header.key !== seatKey(s.cid, "site")) continue;
        if ((r.header.by !== s.by && !office(r.header.by, at)) || (s.claim && at > s.claim.at)) continue;
        const prev = seatIndexByCid.get(s.cid);
        if (!prev || at > prev.at) seatIndexByCid.set(s.cid, { body: r.body, at });
      }
    } else if (r.header.type === "site/card") {
      if (r.header.key === "me") {
        const signer = r.header.by;
        const canonical = resolveDid(signer);
        const rev = Math.max(revoked.get(signer) ?? -1, revoked.get(canonical) ?? -1);
        if (rev < 0 || at > rev) hasCardByDid.add(canonical);
      } else {
        for (const s of seats.list) {
          if (r.header.key !== seatKey(s.cid, "me")) continue;
          if ((r.header.by !== s.by && !office(r.header.by, at)) || (s.claim && at > s.claim.at)) continue;
          hasCardByDid.add(resolveDid(seatDid(s.cid)));
        }
      }
    } else if (r.header.type === "site/page") {
      if (r.header.by === city && isValueMapRecord(r.body.v02)) continue;
      const signer = r.header.by;
      const canonical = resolveDid(signer);
      const rev = Math.max(revoked.get(signer) ?? -1, revoked.get(canonical) ?? -1);
      if (rev >= 0 && at <= rev) continue;
      const pMap = pagesByDid.get(canonical) ?? new Map();
      const prev = pMap.get(r.header.key);
      if (!prev || at > prev.at) {
        const slug = typeof r.body.slug === "string" ? r.body.slug : undefined;
        const title = typeof r.body.title === "string" ? r.body.title : undefined;
        const home = typeof r.body.home === "boolean" ? r.body.home : undefined;
        pMap.set(r.header.key, {
          key: r.header.key,
          ...(slug ? { slug } : {}),
          ...(title ? { title } : {}),
          ...(home !== undefined ? { home } : {}),
          at,
        });
        pagesByDid.set(canonical, pMap);
      }
    } else if (r.header.type === "site/curation") {
      const signer = r.header.by;
      const canonical = resolveDid(signer);
      const rev = Math.max(revoked.get(signer) ?? -1, revoked.get(canonical) ?? -1);
      if (rev >= 0 && at <= rev) continue;
      const cMap = curationsByDid.get(canonical) ?? new Map();
      const prev = cMap.get(r.header.key);
      if (!prev || at > prev.at) {
        const title = typeof r.body.title === "string" ? r.body.title : undefined;
        const slug = typeof r.body.slug === "string" ? r.body.slug : undefined;
        const enabled = typeof r.body.enabled === "boolean" ? r.body.enabled : undefined;
        cMap.set(r.header.key, {
          key: r.header.key,
          ...(title ? { title } : {}),
          ...(slug ? { slug } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
          at,
        });
        curationsByDid.set(canonical, cMap);
      }
    } else if (r.header.type === "site/work") {
      const signer = r.header.by;
      const canonical = resolveDid(signer);
      const rev = Math.max(revoked.get(signer) ?? -1, revoked.get(canonical) ?? -1);
      if (rev >= 0 && at <= rev) continue;
      const workRef = typeof r.body.workRef === "string" ? r.body.workRef.trim() : "";
      if (!workRef) continue;
      const wMap = worksByDid.get(canonical) ?? new Map();
      const prev = wMap.get(r.header.key);
      if (!prev || at > prev.at) {
        const slug = typeof r.body.slug === "string" ? r.body.slug : undefined;
        const hidden = typeof r.body.hidden === "boolean" ? r.body.hidden : undefined;
        const tags = Array.isArray(r.body.tags) ? r.body.tags.filter((t): t is string => typeof t === "string") : undefined;
        wMap.set(r.header.key, {
          workRef,
          ...(slug ? { slug } : {}),
          ...(tags ? { tags } : {}),
          ...(hidden !== undefined ? { hidden } : {}),
          at,
        });
        worksByDid.set(canonical, wMap);
      }
    }
  }

  const validHandles = new Map<string, string>();
  for (const [rawDid, rawName] of handles) {
    const clean = rawName.trim().toLowerCase();
    if (!SITE_NAME.test(clean)) continue;
    const canonical = resolveDid(rawDid);
    validHandles.set(canonical, clean);
  }
  for (const did of [...ownIndexByDid.keys(), ...v02IndexByDid.keys()]) {
    if (!validHandles.has(did) && /^did:v02:[0-9a-f]{64}$/.test(did) && (revoked.get(did) ?? -1) < 0) {
      validHandles.set(did, did.slice(8, 24));
    }
  }

  const siteByDid = new Map<string, GardenSiteRouteInfo>();
  for (const [did, handle] of validHandles) {
    const seatCid = seatOfDid(did);
    let idxBody: Readonly<Record<string, unknown>> | undefined;
    if (seatCid !== undefined) {
      idxBody = seatIndexByCid.get(seatCid)?.body;
    } else {
      idxBody = ownIndexByDid.get(did)?.body;
      if (!idxBody) {
        for (const s of seats.list) {
          if (s.claim?.by === did) {
            const got = seatIndexByCid.get(s.cid)?.body;
            if (got) {
              idxBody = got;
              break;
            }
          }
        }
      }
      if (!idxBody) idxBody = v02IndexByDid.get(did)?.body;
    }
    siteByDid.set(
      did,
      inspectGardenSiteRoutes({
        did,
        handle,
        hasCard: hasCardByDid.has(did),
        index: idxBody,
        pages: pagesByDid.get(did)?.values(),
        curations: curationsByDid.get(did)?.values(),
        works: worksByDid.get(did)?.values(),
      }),
    );
  }

  return {
    cityView: view,
    resolveDid,
    handleOfDid: (did) => validHandles.get(resolveDid(did)) ?? validHandles.get(did),
    siteOfDid: (did) => siteByDid.get(resolveDid(did)) ?? siteByDid.get(did),
  };
}

function isRelevant(type: string, includeEvents: boolean, includeArchive: boolean): boolean {
  if (RELEVANT_BASE.has(type) || type.startsWith("site/")) return true;
  if (includeEvents && (RELEVANT_EVENTS.has(type) || type.startsWith("ev/"))) return true;
  if (includeArchive && (type === "live/report" || type.startsWith("arc/") || type.startsWith("tape/"))) return true;
  return false;
}

function asPlazaPages(items: readonly Item<SitePage>[]): Item<PlazaSitePage>[] {
  return items.map((item) => {
    const rawHome: unknown = Reflect.get(item.body, "home");
    return typeof rawHome === "boolean" ? { ...item, body: { ...item.body, home: rawHome } } : item;
  });
}

export function takeDurationMs(t: Take): number {
  const seen = new Set<number>();
  let end = 0;
  for (const p of t.body.parts ?? []) {
    if (seen.has(p.n)) continue;
    seen.add(p.n);
    end = Math.max(end, p.t0 + p.dur);
  }
  return end > 0 ? end : Math.max(0, (t.body.end ?? t.body.start) - t.body.start);
}

function plazaRecord(record: HeldRecord): HeldRecord {
  if (record.header.type !== Takes.type || !record.body) return record;
  const take = Takes.parse(record);
  if (!take?.body.parts?.length) return record;
  const end = take.body.start + takeDurationMs(take);
  if (!Number.isSafeInteger(end)) return record;
  const { parts: _, ...rest } = record.body;
  return { ...record, body: { ...rest, end } };
}

export function plazaUnit(
  city: string,
  Shows: RecordType<ShowChoice>,
  options: PlazaUnitOptions = {},
): Unit<Paths<HeldRecord>, PlazaSlice> {
  const includeEvents = options.includeEvents ?? true;
  const includeArchive = options.includeArchive ?? true;
  const materials = includeArchive ? archiveMaterialsUnit(city) : undefined;
  const key = `plaza.records${includeEvents ? "" : ":noev"}${includeArchive ? "" : ":noarc"}`;
  return {
    key,
    reads: [
      ...(includeEvents
        ? [
            { to: city, type: "ev/*" },
            { to: city, type: "sola/auto" },
            { to: city, type: "sola/account" },
            { to: city, by: city, type: "ev/*" },
          ]
        : []),
      ...(includeArchive
        ? [
            { to: city, type: "arc/*" },
            { to: city, type: "tape/*" },
            { to: city, type: "live/report" },
            { to: city, by: city, type: "arc/*" },
            { to: city, by: city, type: "tape/*" },
          ]
        : []),
      { to: city, type: "plaza/show" },
      { to: city, type: "site/*" },
      { to: city, type: "garden/name" },
      { to: city, type: GARDEN_REVOKE_TYPE },
      { to: city, type: ZU_INVITE_TYPE },
      ...SEAT_STEP_TYPES.map((type) => ({ to: city, type })),
      { to: city, by: city, type: CITY_CARD_TYPE },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "site/*" },
      { to: city, by: city, type: "garden/name" },
    ],
    version: 11,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isRelevant(rec.header.type, includeEvents, includeArchive)) return state;
      return latest(state, rec, plazaRecord, draft);
    },
    retract: retractPath,
    view(state): PlazaSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const shows = parseHeld(all, Shows, city);
      const sources = materials?.view(state);
      const connects = includeArchive ? v02.with(PlazaConnects, parseHeld(all, PlazaConnects, city)) : [];
      const arcEdits = includeArchive ? v02.with(PlazaArcEdits, parseHeld(all, PlazaArcEdits, city)) : [];
      const cards = v02
        .with(
          Cards,
          parseHeld(all, Cards, city).filter((c) => c.key === "card"),
        )
        .filter((c) => c.key === "card");
      const indexes = v02
        .with(
          PlazaIndexes,
          parseHeld(all, PlazaIndexes, city).filter((i) => i.key === "site"),
        )
        .filter((i) => i.key === "site");
      const pages = asPlazaPages(v02.with(Pages, parseHeld(all, Pages, city)));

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

      const attributionFor = (view: CityView, mergedV02: V02Archive, sharedCalendar?: DomainCalendarSnap): EventAttributionContext => {
        const cal = sharedCalendar ? sharedCalendar.happenings : includeEvents ? calendarFromHeld(all, view, mergedV02) : [];
        return {
          connectedEvents: connectedEventCandidatesMap(connects, mergedV02),
          validEvents: new Set(cal.map((e) => e.ref)),
          seasonRefs: sharedCalendar?.seasonRefs ?? (includeEvents ? seasonRefsFromHeld(all, view, mergedV02) : new Set()),
        };
      };

      return {
        cityName,
        routing: (view) => buildPlazaSiteRouting(all, city, view, v02),
        works: (view, calendar, files, decks) => {
          if (!sources) return [];
          const { archiveMaterials, channels } = sources.resolve(view, calendar, { publicOnly: true });
          const topics = new Set(channels.filter((c) => c.kind === "topic").map((c) => c.id));
          for (const e of calendar.happenings) topics.delete(e.ref);
          const bound = new Map<string, string>();
          for (const item of [...files, ...decks])
            if (item.body.event && !topics.has(item.body.event)) bound.set(ref(item.by, item.key), item.body.event);
          return materialWorks(archiveMaterials, bound, view.did, buildPlazaSiteRouting(all, city, view, v02));
        },
        calendar: (view) => (includeEvents ? calendarFromHeld(all, view, v02) : []),
        archive: (view, sharedCalendar) => {
          if (!includeArchive) return [];
          const mergedV02 = withCalendarV02(v02, sharedCalendar);
          return itemsWithConnectsAndEdits(
            all,
            view,
            mergedV02,
            attributionFor(view, mergedV02, sharedCalendar),
            newestEditsMap(arcEdits, mergedV02),
            sharedCalendar,
          );
        },
        files: (view, sharedCalendar) => {
          if (!includeArchive) return [];
          const mergedV02 = withCalendarV02(v02, sharedCalendar);
          return filesWithV02(all, view, mergedV02, attributionFor(view, mergedV02, sharedCalendar), newestEditsMap(arcEdits, mergedV02));
        },
        decks: (view, sharedCalendar) => {
          if (!includeArchive) return [];
          const mergedV02 = withCalendarV02(v02, sharedCalendar);
          return decksWithV02(all, view, mergedV02, attributionFor(view, mergedV02, sharedCalendar));
        },
        takes: (view, sharedCalendar) => {
          if (!includeArchive) return [];
          const mergedV02 = withCalendarV02(v02, sharedCalendar);
          return takesWithV02(all, view, mergedV02, attributionFor(view, mergedV02, sharedCalendar));
        },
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
