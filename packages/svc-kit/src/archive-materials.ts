import { createHash } from "node:crypto";
import {
  ArchiveTranslations,
  alignmentOffset,
  archiveArticlesFromHeld,
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  archivePublicPlacements,
  articleWorkKind,
  calendarFromHeld,
  classifyArchiveTextItem,
  classifyDocumentRole,
  DeckFlips,
  type DeckMaterial,
  type DocumentMaterialRole,
  documentRoleNeedsPdfBytes,
  eventCredits,
  type FileMaterial,
  googleSlidesShortcut,
  groupBy,
  type Infer,
  type Item,
  inferPresentationSlides,
  isCitySelfCredit,
  isPublicCalendarEvent,
  LIVE_GRACE_MS,
  Materials,
  parseHeld,
  pdfBoxAspectRatio,
  presentationFile,
  presentationLink,
  type RecapPicture,
  type RecapPresentationFile,
  type RecapSource,
  readDeckArticle,
  recordCodeMap,
  recordingBreaks,
  recordSlug,
  resolveCityDid,
  resolveCityRef,
  resolveRecordSlug,
  s,
  type Take,
  Takes,
  type TranscriptGap,
  type TranscriptSeg,
  turnsForDeck,
  v02FromHeld,
} from "@pol/app-kit";
import { CITY_CARD_TYPE, type CityView } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { SEAT_STEP_TYPES } from "@pol/zu";
import { detectImageMimeType } from "rakazo-context/attachments";
import {
  buildTranscriptPromptLines,
  formatClock,
  mergeTranscriptSegs,
  parseTextTranscriptToFile,
  recapSpeechOnly,
  slideSample,
  usableRecapSpeech,
} from "./transcript.ts";

export { buildTranscriptPromptLines, formatClock, mergeTranscriptSegs, recapSpeechOnly, slideSample, usableRecapSpeech };

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function isPdfBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

export const WaitReason = s.oneOf("missing_recording", "missing_slides", "missing_files", "incomplete_audio");
export const RecapWait = s.object({
  event: s.text(600),
  recordingRef: s.optional(s.text(600)),
  deckRef: s.optional(s.text(600)),
  status: WaitReason,
  existingArticle: s.optional(s.boolean()),
  failedAudio: s.optional(s.text(128)),
});
export type RecapWait = Infer<typeof RecapWait>;

export const RECAP_WATCHED_TYPES: readonly string[] = [
  "ev/event",
  "ev/edit",
  "ev/review",
  "ev/trash",
  "ev/hosts",
  "ev/places",
  "sola/auto",
  "sola/account",
  "arc/item",
  "arc/deck",
  "arc/file",
  "arc/flip",
  "arc/article",
  "arc/mark",
  "arc/connect",
  "arc/hide",
  ArchiveTranslations.type,
  "tape/take",
  "v02/link",
  "city/role",
  "city/card",
  CITY_CARD_TYPE,
  "city/invite",
  ...SEAT_STEP_TYPES,
];

export interface ArchiveBlobReader {
  readonly readBlob: (cid: string | undefined) => Uint8Array | undefined;
  readonly hasBlob: (cid: string, expectedSize?: number) => boolean;
}

type DocumentRoleFile = Pick<FileMaterial, "file" | "title" | "pages" | "cover" | "w" | "h">;

function documentRoleInput(file: DocumentRoleFile, explicitRole?: DocumentMaterialRole) {
  return {
    title: file.title,
    fileName: file.file.name,
    mime: file.file.type,
    pages: file.pages,
    width: file.cover?.w ?? file.w,
    height: file.cover?.h ?? file.h,
    explicitRole,
  };
}

export function resolveDocumentRole(
  readBlob: (cid: string | undefined) => Uint8Array | undefined,
  file: DocumentRoleFile,
  explicitRole?: DocumentMaterialRole,
): DocumentMaterialRole | "pending" {
  const input = documentRoleInput(file, explicitRole);
  if (!documentRoleNeedsPdfBytes(input)) return classifyDocumentRole(input);
  const bytes = readBlob(file.file.cid);
  if (!bytes) return "pending";
  const ratio = pdfBoxAspectRatio(bytes);
  return classifyDocumentRole({
    ...input,
    ...(ratio ? { width: ratio, height: 1 } : {}),
  });
}

export function documentRole(
  readBlob: (cid: string | undefined) => Uint8Array | undefined,
  file: DocumentRoleFile,
  explicitRole?: DocumentMaterialRole,
): DocumentMaterialRole {
  const resolved = resolveDocumentRole(readBlob, file, explicitRole);
  return resolved === "pending" ? classifyDocumentRole(documentRoleInput(file, explicitRole)) : resolved;
}

type FileEntry = FileMaterial["file"];
export type ArchiveSlides = Pick<DeckMaterial, "files" | "title" | "event" | "take" | "sharer" | "from"> & { readonly pages?: number };

export interface ArchiveRecording {
  readonly ref: string;
  readonly at: number;
  readonly title: string;
  readonly item: Item<unknown>;
  readonly take?: Take;
  readonly audio?: FileEntry;
  readonly recordingParts: NonNullable<RecapSource["recordingParts"]>;
  readonly parts?: RecapSource["parts"];
  readonly durationMs?: number;
  readonly transcript?: string;
  readonly transcriptPatches?: readonly string[];
  readonly incomplete?: boolean;
  readonly breaks?: readonly TranscriptGap[];
  readonly replacement?: RecapSource["replacement"];
}

export interface RecapCandidate {
  readonly id: string;
  readonly event: string;
  readonly eventTitle: string;
  readonly agendaSpeakers: readonly string[];
  readonly eventStart: number;
  readonly eventEnd: number;
  readonly path: string;
  readonly recording: ArchiveRecording;
  readonly deck: Item<ArchiveSlides>;
  readonly deckRef: string;
  readonly article: "published" | "missing" | "unavailable";
  readonly reviewOnly: boolean;
  readonly url?: string;
  readonly photos: readonly Item<FileMaterial>[];
}

export interface RecapDraftInput {
  readonly source: RecapSource;
  readonly published: boolean;
  readonly title: string;
  readonly material: string;
  readonly attachments: readonly { name: string; mime: string; text?: string; cid?: string; skipModel?: boolean }[];
  readonly version: string;
  readonly attempt: number;
}

export interface EventEntry {
  readonly ref: string;
  readonly title: string;
  readonly path: string;
  readonly start: number;
  readonly recordings: number;
  readonly decks: number;
  readonly links: string[];
  readonly photos: number;
  readonly article: RecapCandidate["article"];
  readonly ready: boolean;
  readonly session?: string;
  readonly status: string;
  readonly reviewOnly?: boolean;
  readonly recording?: string;
  readonly slides?: string;
  readonly recordingRef?: string;
  readonly originalRecordingRef?: string;
  readonly deckRef?: string;
  readonly breaks?: readonly TranscriptGap[];
}

export function pendingMaterials(row: EventEntry): RecapWait | undefined {
  if (
    !WaitReason.is(row.status) ||
    (row.recordings > 1 && !row.recordingRef) ||
    (row.decks > 1 && !row.deckRef) ||
    row.article === "unavailable"
  )
    return;
  return {
    event: row.ref,
    status: row.status,
    ...(row.article === "published" ? { existingArticle: true } : {}),
    ...(row.recordingRef ? { recordingRef: row.recordingRef } : {}),
    ...(row.deckRef && row.deckRef !== row.recordingRef ? { deckRef: row.deckRef } : {}),
  };
}

export function recapReferences(source: RecapSource) {
  const [recordingRef, deckRef] = source.from;
  return {
    event: source.event,
    ...(recordingRef ? { recordingRef } : {}),
    ...(deckRef && (source.presentation || source.pictures.some((p) => p.slide)) ? { deckRef } : {}),
    ...(source.replacement ? { originalRecordingRef: source.replacement.original } : {}),
  };
}

export function matchesRecap(
  row: Pick<RecapWait, "event" | "recordingRef" | "deckRef"> & { readonly originalRecordingRef?: string },
  target: RecapWait,
) {
  return (
    row.event === target.event &&
    (!target.recordingRef || row.recordingRef === target.recordingRef || row.originalRecordingRef === target.recordingRef) &&
    (!target.deckRef || row.deckRef === target.deckRef)
  );
}

export function uniqueSession(items: readonly EventEntry[], target: RecapWait): EventEntry | undefined {
  const matching = items.filter((row) => matchesRecap({ ...row, event: row.ref }, target));
  return matching.length === 1 ? matching[0] : undefined;
}

export function canDraftRecap(article: RecapCandidate["article"], privateDraft = false): boolean {
  return article === "missing" || (privateDraft && article === "published");
}

const isSlides = (file: FileEntry) => presentationFile(file) !== undefined;
const rasterExtensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
]);

type CalendarList = ReturnType<typeof calendarFromHeld>;

function groupByLink<T>(rows: readonly T[], link: (item: T) => string | undefined, here: (value: string) => string) {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const target = link(row);
    if (!target) continue;
    const key = here(target);
    const list = out.get(key);
    if (list) list.push(row);
    else out.set(key, [row]);
  }
  return out;
}

export function scanPublicEventArchive(opts: {
  readonly held: readonly HeldRecord[];
  readonly view: CityView;
  readonly city: string;
  readonly filterEvents?: (calendar: CalendarList, helpers: { readonly here: (value: string) => string }) => CalendarList;
  readonly includeTake?: (take: Take) => boolean;
}) {
  const { held, view, city, filterEvents, includeTake } = opts;
  const old = v02FromHeld(held, city);
  const here = (value: string) => resolveCityRef(view, old.here(value));
  const refOf = (item: { readonly by: string; readonly key: string }) => here(`${item.by}~${item.key}`);
  const calendar = calendarFromHeld(held, view, old);
  const events = filterEvents ? filterEvents(calendar, { here }) : calendar;
  if (events.length === 0) return undefined;

  const placements = archivePublicPlacements(held, view, calendar, here);
  const published = (item: Item<{ readonly private?: boolean; readonly event?: string }>, type?: string) =>
    !item.pending &&
    !item.archived &&
    !item.body.private &&
    placements(resolveCityDid(view, item.by), [refOf(item)], item.body.event, type);

  const visibleItems = archiveFromHeld(held, view, old).filter((it) => Boolean(published(it)));
  const visibleCids = new Set(visibleItems.map((it) => it.cid));
  const restrictedTakes = new Set(
    parseHeld(held, Materials, city)
      .filter((it) => it.key.startsWith("tape-") && !visibleCids.has(it.cid))
      .map((it) => here(`${it.by}~${it.key.slice(5)}`)),
  );

  const rawTakes = parseHeld(held, Takes, city);
  const publicTakes = old
    .with(Takes, rawTakes)
    .filter(
      (take) =>
        !take.archived &&
        !take.pending &&
        !restrictedTakes.has(refOf(take)) &&
        (!includeTake || includeTake(take)) &&
        Boolean(placements(resolveCityDid(view, take.by), [refOf(take), `${take.by}~tape-${take.key}`], take.body.event, Takes.type)),
    );

  const publicDecks = archiveDecksFromHeld(held, view, old).filter((d) => Boolean(published(d)));
  const rawArticles = archiveArticlesFromHeld(held, view, old);
  const publicArticles = rawArticles.filter((a) => Boolean(published(a)));

  const takesByEvent = groupByLink(publicTakes, (t) => t.body.event, here);
  const decksByEvent = groupByLink(publicDecks, (d) => d.body.event, here);
  const decksByTake = groupByLink(publicDecks, (d) => d.body.take, here);
  const filesByEvent = new Map<string, Item<FileMaterial>[]>();
  for (const file of archiveFilesFromHeld(held, view, old)) {
    const matched = published(file);
    if (!matched) continue;
    for (const ev of matched) {
      const evRef = here(ev.ref);
      const list = filesByEvent.get(evRef);
      if (list) list.push(file);
      else filesByEvent.set(evRef, [file]);
    }
  }

  return {
    old,
    here,
    refOf,
    calendar,
    events,
    placements,
    published,
    visibleItems,
    rawTakes,
    publicTakes,
    publicDecks,
    rawArticles,
    publicArticles,
    takesByEvent,
    decksByEvent,
    decksByTake,
    filesByEvent,
  };
}

export type PublicEventArchive = NonNullable<ReturnType<typeof scanPublicEventArchive>>;

export function hasUnresolvedSlideConflict(
  archive: Pick<PublicEventArchive, "here" | "refOf" | "takesByEvent" | "filesByEvent" | "decksByEvent" | "decksByTake">,
  readBlob: (cid: string | undefined) => Uint8Array | undefined,
  eventRef: string,
): boolean {
  const { here, refOf, takesByEvent, filesByEvent, decksByEvent, decksByTake } = archive;
  const takes = takesByEvent.get(eventRef) ?? [];
  const evFiles = filesByEvent.get(eventRef) ?? [];
  const audioFiles = takes.length === 0 ? evFiles.filter((f) => f.body.kind === "audio") : [];
  const recordingRefs = [...takes.map((t) => refOf(t)), ...audioFiles.map((f) => refOf(f))];
  if (recordingRefs.length === 0) return false;

  const deckMap = new Map<string, Item<DeckMaterial>>();
  for (const d of decksByEvent.get(eventRef) ?? []) deckMap.set(refOf(d), d);
  for (const t of takes) {
    for (const d of decksByTake.get(refOf(t)) ?? []) deckMap.set(refOf(d), d);
  }
  const evDecks = [...deckMap.values()];

  const standaloneSlides = evFiles.filter((f) => {
    if (f.body.kind !== "file") return false;
    const format = presentationFile(f.body.file);
    if (!format) return false;
    if (evDecks.some((d) => d.body.files.some((df) => df.cid === f.body.file.cid))) return false;
    if (format === "pdf" && documentRole(readBlob, f.body) === "file") return false;
    return true;
  });

  const unpairedDecks = evDecks.filter((d) => !d.body.take?.trim());
  const slidePoolCount = unpairedDecks.length + standaloneSlides.length;

  for (const take of takes) {
    const tRef = refOf(take);
    const pairedDecks = evDecks.filter((d) => d.body.take && here(d.body.take) === tRef);
    if (pairedDecks.length > 1) return true;
    const locked = pairedDecks.length === 1 || Boolean(take.body.turns && take.body.turns.length > 0);
    if (!locked && (slidePoolCount > 1 || (recordingRefs.length > 1 && slidePoolCount >= 1))) {
      return true;
    }
  }
  if (takes.length === 0 && audioFiles.length > 0) {
    if (slidePoolCount > 1 || (audioFiles.length > 1 && slidePoolCount >= 1)) return true;
  }
  return false;
}

function readRecordingTranscriptSegs(
  readBlob: ArchiveBlobReader["readBlob"],
  recording: Pick<ArchiveRecording, "transcript" | "transcriptPatches">,
): TranscriptSeg[] {
  const baseBytes = readBlob(recording.transcript);
  const patchBytes = (recording.transcriptPatches ?? []).map((cid) => readBlob(cid));
  return mergeTranscriptSegs(baseBytes, patchBytes);
}

function recordedTurns(take: Take | undefined, deck: Item<ArchiveSlides>, key: string, here: (ref: string) => string, allowLabel = false) {
  const file = deck.body.files[0]?.cid;
  const turns = turnsForDeck(take?.body.turns, file, (ref) => here(ref) === key);
  return turns?.deck || (file && turns?.src === file) || allowLabel ? turns : undefined;
}

function missingMediaFiles(
  blobs: ArchiveBlobReader,
  cityEditorial: boolean | undefined,
  recording: ArchiveRecording,
  deck: Item<ArchiveSlides>,
): boolean {
  return (
    (Boolean(cityEditorial) && recording.recordingParts.some((part) => !blobs.hasBlob(part.cid))) ||
    deck.body.files.some((f) => !blobs.hasBlob(f.cid, f.size)) ||
    (recording.parts
      ? recording.parts.some((p) => !blobs.hasBlob(p.cid))
      : !!recording.audio && !blobs.hasBlob(recording.audio.cid, recording.audio.size))
  );
}

function photoFromBlob(readBlob: ArchiveBlobReader["readBlob"], file: FileEntry, ref: string, slide?: number): RecapPicture | undefined {
  const bytes = readBlob(file.cid);
  if (!bytes || !rasterExtensions.has(file.type) || detectImageMimeType(bytes) !== file.type) return;
  return { cid: file.cid, mime: file.type, size: bytes.byteLength, ref, ...(slide !== undefined ? { slide } : {}) };
}

function prepareCandidatePictures(readBlob: ArchiveBlobReader["readBlob"], candidate: RecapCandidate) {
  const { deck, deckRef, photos } = candidate;
  const pictures: RecapPicture[] = [];
  const slideCount = Math.max(deck.body.pages ?? 0, deck.body.files.length);
  const visuals: object[] = [];
  const attachments: { name: string; cid: string; mime: string; skipModel: true }[] = [];
  let remaining = 200 * 1024 * 1024;
  const add = (pic: RecapPicture, info: object) => {
    if (pictures.length >= 240 || pictures.some((p) => p.cid === pic.cid && p.slide === pic.slide)) return;
    pictures.push(pic);
    const extension = rasterExtensions.get(pic.mime);
    if (extension && pic.size <= remaining && attachments.length < 64) {
      const name = `visual-${pictures.length}.${extension}`;
      attachments.push({ name, cid: pic.cid, mime: pic.mime, skipModel: true });
      remaining -= pic.size;
      visuals.push({ asset: pictures.length, path: `/workspace/inputs/${name}`, ...info });
    } else visuals.push({ asset: pictures.length, ...info });
  };
  for (const p of photos) {
    const pic = photoFromBlob(readBlob, p.body.file, `${p.by}~${p.key}`);
    if (pic) add(pic, { photo: p.body.title, description: p.body.about });
  }
  const remainingPages = 240 - pictures.length;
  const first = deck.body.files[0];
  if (candidate.url) {
    return;
  }
  if (first && isSlides(first)) {
    const bytes = readBlob(first.cid);
    if (!bytes) return;
    const format = presentationFile(first);
    if (format === "pdf" && !isPdfBytes(bytes)) return;
    if (format === "pptx" && (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04)) {
      return;
    }
    const ext = format === "pdf" ? "pdf" : "pptx";
    const name = `deck.${ext}`;
    attachments.push({ name, cid: first.cid, mime: first.type, skipModel: true });
    const inferredPages = !deck.body.pages ? inferPresentationSlides(bytes, first)?.pages : undefined;
    return {
      pictures,
      visuals,
      attachments,
      slideCount: Math.max(1, deck.body.pages ?? inferredPages ?? 0),
      presentationFile: {
        cid: first.cid,
        mime: first.type,
        size: bytes.byteLength,
        ...(first.name ? { name: first.name } : {}),
      } satisfies RecapPresentationFile,
      deckPath: `/workspace/inputs/${name}`,
    };
  }
  if (!deck.body.files.length && deckRef === candidate.recording.ref) return { pictures, visuals, attachments, slideCount: 0 };
  const pages = deck.body.files.map((file, i) => ({ file, slide: i + 1 }));
  for (const { file, slide } of slideSample(pages, remainingPages)) {
    const pic = photoFromBlob(readBlob, file, deckRef, slide);
    if (!pic) return;
    add(pic, { slide, name: file.name });
  }
  if (!pictures.some((p) => p.slide)) throw new Error("This presentation has no readable slides.");
  return { pictures, visuals, attachments, slideCount };
}

export interface RecapScanFilter {
  readonly slug?: string | undefined;
  readonly includeEmpty?: boolean;
  readonly event?: string | undefined;
  readonly allowTranscriptOnly?: boolean;
  readonly privateDraft?: boolean;
}

export interface RecapHistoryEntry {
  readonly id: string;
  readonly state: string;
  readonly from?: readonly string[];
}

export interface RecapScanPolicy {
  readonly city: string;
  readonly now: number;
  readonly delay: number;
  readonly since: number;
  readonly manual: boolean;
  readonly review?: boolean | undefined;
  readonly personalRule?: string | undefined;
  readonly cityEditorial?: boolean | undefined;
  readonly history?: readonly RecapHistoryEntry[] | undefined;
}

export interface RecapScanInput extends RecapScanPolicy {
  readonly version: string;
  readonly view: CityView;
  readonly held: readonly HeldRecord[];
  readonly blobs: ArchiveBlobReader;
  readonly filter?: RecapScanFilter | undefined;
  readonly photosFor?: "current" | "schedule" | RecapSource | undefined;
}

const MAX_SESSION_PHOTOS = 36;

export function scanRecapCandidates(input: RecapScanInput) {
  const { city, version, view, held, blobs, now, delay, since, manual, review, personalRule, cityEditorial } = input;
  const filter = input.filter ?? {};
  const photosFor = input.photosFor ?? "current";
  const archive = scanPublicEventArchive({
    held,
    view,
    city,
    filterEvents: (calendar) =>
      calendar
        .filter(
          (e) =>
            e.standing === "on" &&
            !e.archived &&
            isPublicCalendarEvent(e) &&
            e.body.end > e.body.start &&
            (!cityEditorial || (e.body.end > since && (e.body.state !== "live" || now > Math.max(e.body.end, e.at) + LIVE_GRACE_MS))) &&
            (!personalRule ||
              (e.body.end > since && (personalRule === "*" || e.body.title.toLowerCase().includes(personalRule.toLowerCase())))) &&
            e.body.end + delay * 60_000 <= now,
        )
        .sort((a, b) => b.body.end - a.body.end || a.ref.localeCompare(b.ref)),
    includeTake: (take) =>
      (!cityEditorial || (take.body.end !== undefined && take.body.end > take.body.start)) && (!take.body.end || take.body.end <= now),
  });
  if (!archive) return;

  const { old, here, refOf: ref, events, visibleItems, publicTakes: takes, publicDecks: decks, publicArticles: parsedArticles } = archive;
  const channels = events.map((ev) => ({ id: sha256Hex(ev.ref), ev }));
  const codes = recordCodeMap(channels.map((c) => c.id));
  const selectedEvent = filter.slug
    ? resolveRecordSlug(
        filter.slug,
        channels,
        (c) => c.id,
        (c) => c.ev.body.title,
        codes,
      )?.ev
    : undefined;
  const items: EventEntry[] = [];
  const office = [city, ...view.holders.coordinator, ...view.holders.curator];
  const byLink = <T>(rows: readonly T[], link: (item: T) => string | undefined) => groupByLink(rows, link, here);
  const links = visibleItems.filter((item) => item.body.kind === "link" && item.body.url && presentationLink(item.body.url));
  const heldBodyByRecordCid = new Map<string, string>();
  for (const h of held) {
    if (h.header.body) heldBodyByRecordCid.set(h.cid.toString(), h.header.body.toString());
  }
  const eventTranscriptItems = byLink(
    visibleItems.filter(
      (item) =>
        !(item.body.text?.length === 20_000 && item.body.text.endsWith("…")) &&
        classifyArchiveTextItem(item.body) === "transcript" &&
        Boolean(item.body.text?.trim()),
    ),
    (x) => x.body.event,
  );
  const eventLinks = byLink(links, (x) => x.body.event);
  const articles = byLink(parsedArticles, (item) => item.body.deck);
  const standalone = parsedArticles.filter((art) => !art.body.deck?.trim() && articleWorkKind(art.body) === "recap");
  const standaloneRecapsByEvent = byLink(standalone, (art) => art.body.event);
  const standaloneRecapsBySource = groupBy(
    standalone.flatMap((article) => (article.body.from ?? []).map((source) => ({ source: here(source), article }))),
    (row) => row.source,
  );
  const residents = new Set(view.residents);
  const articleState = (
    deck: Item<ArchiveSlides> | undefined,
    hosts: ReadonlySet<string>,
    recorder?: string,
    recordingRef?: string,
    originalRecordingRef?: string,
    singleSessionEvent?: string,
  ): RecapCandidate["article"] => {
    let state: RecapCandidate["article"] = "missing";
    const deckKey = deck && ref(deck);
    const linked = new Set([
      ...(deckKey ? (articles.get(deckKey) ?? []) : []),
      ...[deckKey, recordingRef, originalRecordingRef].flatMap((key) =>
        key ? (standaloneRecapsBySource.get(key)?.map(({ article }) => article) ?? []) : [],
      ),
      ...(singleSessionEvent ? (standaloneRecapsByEvent.get(singleSessionEvent) ?? []) : []),
    ]);
    for (const article of linked) {
      if (
        article.by !== deck?.by &&
        article.by !== deck?.body.sharer?.by &&
        article.by !== recorder &&
        !residents.has(article.by) &&
        !hosts.has(resolveCityDid(view, article.by))
      )
        continue;
      const data = blobs.readBlob(article.body.file);
      if (data && readDeckArticle(data)) return "published";
      state = "unavailable";
    }
    return state;
  };
  const recordingSlides = byLink(decks, (x) => (!x.body.event ? x.body.take : undefined));
  const cityGapPatches = byLink(
    old
      .with(ArchiveTranslations, parseHeld(held, ArchiveTranslations, city))
      .filter((tr) => !tr.archived && !tr.pending && tr.by === city && !tr.body.lang.trim())
      .sort((a, b) => a.at - b.at || a.cid.localeCompare(b.cid)),
    (tr) => tr.body.take,
  );
  const unbound = new Map(takes.filter((t) => !t.body.event).map((t) => [ref(t), t]));
  const candidates: RecapCandidate[] = [];
  const history = typeof photosFor === "object" ? photosFor : undefined;

  for (const ev of events) {
    if (filter.slug && selectedEvent !== ev) continue;
    const event = here(ev.ref);
    if (filter.event && event !== filter.event) continue;
    const hosts = cityEditorial ? (ev.hosts ?? [ev.host]) : [ev.host, ...(ev.hosts ?? [])];
    const speakers = new Set([...office, ...hosts].map((did) => resolveCityDid(view, did)));
    const trusted = (item: { by: string }) => speakers.has(resolveCityDid(view, item.by));
    const readable = (item: { by: string }) => trusted(item) || review === true;
    const materials = (archive.filesByEvent.get(event) ?? []).filter(readable);
    const original = history && materials.find((f) => ref(f) === history.from[1] && f.body.kind === "file" && isSlides(f.body.file));
    const linked = (eventLinks.get(event) ?? []).filter(readable);
    const eventDecks: Item<ArchiveSlides>[] = (archive.decksByEvent.get(event) ?? []).filter(readable);
    const selected = new Map((archive.takesByEvent.get(event) ?? []).filter(readable).map((t) => [ref(t), t]));
    for (const d of eventDecks) {
      const take = d.body.take && unbound.get(here(d.body.take));
      if (take && readable(take) && (take.by === d.by || office.includes(d.by))) selected.set(ref(take), take);
    }
    const recordings: ArchiveRecording[] = [];
    for (const [key, take] of selected) {
      const ordered = [...(take.body.parts ?? [])].sort((a, b) => a.t0 - b.t0 || a.n - b.n);
      const allParts = take.body.end ? ordered : [];
      const durationMs = allParts.reduce((max, p) => Math.max(max, p.t0 + p.dur), 0);
      const tx = blobs.readBlob(take.body.text?.file);
      const patches = (cityGapPatches.get(key) ?? []).filter(
        (tr) => !(take.by === city && take.key.startsWith("venue-take-") && tr.at < take.at),
      );
      const patchBytes: Uint8Array[] = [];
      const appliedPatchCids: string[] = [];
      for (const patch of patches) {
        const bytes = blobs.readBlob(patch.body.file);
        if (!bytes) continue;
        patchBytes.push(bytes);
        appliedPatchCids.push(patch.body.file);
      }
      const speech = mergeTranscriptSegs(tx, patchBytes);
      const hasTranscript = speech.length > 0 && usableRecapSpeech(speech, durationMs || undefined).length > 0;
      const transcript = hasTranscript ? take.body.text?.file : undefined;
      const transcriptPatches = hasTranscript && appliedPatchCids.length > 0 ? appliedPatchCids : undefined;
      const parts = hasTranscript ? [] : allParts;
      const first = parts[0];
      if (!hasTranscript && !first) continue;
      const breaks = recordingBreaks(allParts);
      const incomplete = breaks.length > 0 || allParts.some((part) => part.dur <= 0 || part.t0 < 0);
      recordings.push({
        ref: key,
        at: take.at,
        title: take.body.title,
        item: take,
        take,
        recordingParts: ordered.map((p) => ({ cid: p.file, offset: p.t0 })),
        ...(incomplete ? { incomplete: true, breaks } : {}),
        ...(transcript ? { transcript } : {}),
        ...(transcriptPatches ? { transcriptPatches } : {}),
        ...(durationMs > 0 ? { durationMs } : {}),
        ...(first
          ? {
              audio: { cid: first.file, type: first.mime, size: first.size },
              parts: parts.map((p) => ({ cid: p.file, mime: p.mime, offset: p.t0 })),
            }
          : {}),
      });
    }
    if (!recordings.length) {
      for (const f of materials)
        if (f.body.kind === "audio")
          recordings.push({
            ref: ref(f),
            at: f.at,
            title: f.body.title,
            item: f,
            audio: f.body.file,
            recordingParts: [{ cid: f.body.file.cid, offset: 0 }],
          });
    }
    if (!recordings.length) {
      for (const txItem of (eventTranscriptItems.get(event) ?? []).filter(readable)) {
        const bodyCidStr = heldBodyByRecordCid.get(txItem.cid);
        const parsed = txItem.body.text ? parseTextTranscriptToFile(txItem.body.text) : undefined;
        if (!bodyCidStr || !parsed?.segs.length || !blobs.readBlob(bodyCidStr)) continue;
        recordings.push({
          ref: ref(txItem),
          at: txItem.at,
          title: txItem.body.title,
          item: txItem,
          recordingParts: [],
          transcript: bodyCidStr,
        });
      }
    }
    for (const r of recordings) eventDecks.push(...(recordingSlides.get(r.ref) ?? []).filter(readable));
    let documents = 0;
    const linksById = new Map<string, string>();
    const formats: string[] = [];
    for (const f of materials) {
      const format = presentationFile(f.body.file);
      if (!format || eventDecks.some((d) => d.body.files.some((p) => p.cid === f.body.file.cid))) continue;
      if (format === "pdf" && documentRole(blobs.readBlob, f.body) === "file") {
        documents++;
        continue;
      }
      if (format === "gslides") {
        formats.push(format);
        const bytes = blobs.readBlob(f.body.file.cid);
        const url = bytes && googleSlidesShortcut(bytes);
        if (url) linksById.set(ref(f), url);
        continue;
      }
      eventDecks.push({
        ...f,
        body: { title: f.body.title, files: [f.body.file], ...(f.body.pages ? { pages: f.body.pages } : {}), event },
      });
    }
    if (!eventDecks.length && review) {
      for (const link of linked) {
        if (!link.body.url) continue;
        linksById.set(ref(link), link.body.url);
        eventDecks.push({ ...link, body: { event, title: link.body.title, files: [] } });
      }
      for (const file of materials) {
        if (linksById.has(ref(file)) && presentationFile(file.body.file) === "gslides")
          eventDecks.push({ ...file, body: { event, title: file.body.title, files: [file.body.file] } });
      }
    }
    const photos = materials
      .filter((f) => f.body.kind === "image" && rasterExtensions.has(f.body.file.type))
      .sort((a, b) => a.at - b.at || a.cid.localeCompare(b.cid));
    const basics = {
      ref: event,
      title: ev.body.title,
      path: `/archive/e/${recordSlug(sha256Hex(ev.ref), ev.body.title, codes)}`,
      start: ev.body.start,
      recordings: recordings.length,
      decks: eventDecks.length,
      photos: photos.length,
      links: [...formats, ...linked.flatMap((x) => presentationLink(x.body.url ?? "") ?? [])].slice(0, 10),
      documents,
    };
    const before = items.length;
    const sessions: Item<ArchiveSlides>[] =
      review && !eventDecks.length
        ? recordings.map((r) => ({
            ...r.item,
            ...(r.take ? { by: r.take.by, key: r.take.key } : {}),
            body: { event, title: "", files: [], take: r.ref },
          }))
        : eventDecks;
    for (const deck of sessions) {
      const deckRef = ref(deck);
      const explicit = deck.body.take ? here(deck.body.take) : undefined;
      const matches = recordings.filter((r) => (explicit ? r.ref === explicit : recordedTurns(r.take, deck, deckRef, here)));
      let recording =
        matches.length === 1 ? matches[0] : !explicit && recordings.length === 1 && eventDecks.length === 1 ? recordings[0] : undefined;
      const url = linksById.get(deckRef);
      const slideLessSession = Boolean(review && !eventDecks.length && explicit === recording?.ref);
      if (!recording || (!deck.body.files.length && !url && !slideLessSession && deckRef !== recording.ref)) continue;
      if (review && recording.incomplete && recording.breaks?.length && (recording.transcript || recording.transcriptPatches?.length)) {
        const originalRec = recording;
        const segs = readRecordingTranscriptSegs(blobs.readBlob, recording);
        if (segs.length > 0) {
          const aligned = recordings.flatMap((other) => {
            if (
              other.incomplete ||
              !other.take ||
              !other.durationMs ||
              (!other.transcript && !other.transcriptPatches?.length) ||
              !other.recordingParts.length ||
              !other.recordingParts.every((p) => blobs.hasBlob(p.cid))
            )
              return [];
            const lines = readRecordingTranscriptSegs(blobs.readBlob, other);
            if (!lines.length) return [];
            const offsetMs = alignmentOffset(segs, lines, originalRec.breaks ?? []);
            if (offsetMs === undefined || offsetMs < -1000 || other.durationMs + 1000 < (originalRec.durationMs ?? 0) + offsetMs) return [];
            return [{ ...other, replacement: { original: originalRec.ref, offsetMs } }];
          });
          if (aligned.length === 1 && aligned[0]) recording = aligned[0];
        }
      }
      const transcript = recording.transcript;
      const hasTranscript = Boolean(transcript || recording.transcriptPatches?.length);
      if (!hasTranscript && !recording.audio) continue;
      const otherSessionRefs = new Set<string>([
        ...recordings.map((r) => r.ref).filter((r) => r !== recording.ref && r !== recording.replacement?.original),
        ...sessions.map((s) => ref(s)).filter((r) => r !== deckRef),
      ]);
      const eligible = photos.filter((p) => {
        if (deck.body.files.some((f) => f.cid === p.body.file.cid)) return false;
        const fromRefs = (p.body.from ?? []).map(here);
        const matchesThisSession = fromRefs.some((r) => r === recording.ref || r === recording.replacement?.original || r === deckRef);
        if (matchesThisSession) return true;
        return !fromRefs.some((r) => otherSessionRefs.has(r));
      });
      let attached = photosFor === "schedule" ? eligible.slice(0, MAX_SESSION_PHOTOS) : eligible.slice(-MAX_SESSION_PHOTOS);
      if (!manual && Math.max(ev.body.end, recording.at, deck.at, ...attached.map((f) => f.at)) < since) continue;
      const file = deck.body.files[0];
      const sessionDeckRef =
        original &&
        recording.take &&
        explicit === recording.ref &&
        recording.ref === history?.from[0] &&
        deck.body.from?.some((value) => here(value) === ref(original)) &&
        deck.body.files.length === 1 &&
        file?.cid === original.body.file.cid &&
        file.size === original.body.file.size &&
        presentationFile(file) === presentationFile(original.body.file)
          ? ref(original)
          : deckRef;
      const recordingDigest =
        hasTranscript && recording.recordingParts.length > (recording.parts?.length ?? 0)
          ? sha256Hex(JSON.stringify([recording.recordingParts, recording.durationMs]))
          : undefined;
      const sessionId = (selectedPhotos: typeof eligible, legacy = !!history && !history.recordingParts) =>
        sha256Hex(
          JSON.stringify([
            city,
            event,
            recording.ref,
            transcript ?? recording.parts ?? recording.audio?.cid,
            ...(recording.transcriptPatches?.length ? [recording.transcriptPatches] : []),
            ...(hasTranscript && recording.parts ? [recording.parts, recording.durationMs] : []),
            ...(recordingDigest && !legacy ? [recordingDigest] : []),
            sessionDeckRef,
            ...(url ? [deck.cid] : []),
            deck.body.files.map((f) => f.cid),
            selectedPhotos.map((f) => f.body.file.cid),
          ]),
        ).slice(0, 32);
      const priorPhotos = (refs: readonly string[]) => eligible.filter((p) => refs.includes(`${p.by}~${p.key}`));
      if (history && sessionId(attached) !== history.id) attached = priorPhotos(history.from);
      if (
        photosFor === "schedule" &&
        !manual &&
        input.history?.some(({ from, id }) => {
          if (from?.[0] !== recording.ref || from[1] !== deckRef) return false;
          const prevPhotos = priorPhotos(from);
          return sessionId(prevPhotos) === id || (!!recordingDigest && sessionId(prevPhotos, true) === id);
        })
      )
        continue;
      const id = sessionId(attached);
      const article = articleState(
        deck,
        speakers,
        explicit ? recording.take?.by : undefined,
        recording.ref,
        recording.replacement?.original,
        recordings.length <= 1 && sessions.length <= 1 ? event : undefined,
      );
      const draftable = canDraftRecap(article, filter.privateDraft);
      const missingMedia = missingMediaFiles(blobs, cityEditorial, recording, deck);
      const reviewOnly = !trusted(deck) || !trusted({ by: recording.ref.split("~")[0] ?? "" }) || attached.some((p) => !trusted(p));
      const needsConfirmation =
        !url && !deck.body.files.length && deckRef === recording.ref && !recording.recordingParts.length && !filter.allowTranscriptOnly;
      const status = needsConfirmation
        ? "transcript_only"
        : missingMedia
          ? "missing_files"
          : recording.incomplete
            ? "incomplete_audio"
            : article === "published"
              ? "published"
              : article === "unavailable"
                ? "check_article"
                : url
                  ? "check_access"
                  : recording.audio
                    ? "transcribe"
                    : "ready";
      items.push({
        ...basics,
        ...(!needsConfirmation ? { session: id } : {}),
        recording: recording.title,
        recordingRef: recording.ref,
        ...(recording.replacement ? { originalRecordingRef: recording.replacement.original } : {}),
        deckRef,
        ...(recording.breaks?.length ? { breaks: recording.breaks } : {}),
        slides: deck.body.title,
        article,
        reviewOnly,
        ready: !needsConfirmation && !url && !missingMedia && !recording.incomplete && draftable && !(cityEditorial && reviewOnly),
        status,
      });
      if (!missingMedia && !recording.incomplete)
        candidates.push({
          id,
          event,
          eventTitle: ev.body.title,
          agendaSpeakers: (eventCredits(ev.body.agenda ?? [], []).performer ?? []).flatMap((p) =>
            p.name && !isCitySelfCredit(p, view) ? [p.name] : [],
          ),
          eventStart: ev.body.start,
          eventEnd: ev.body.end,
          path: basics.path,
          recording,
          deck,
          deckRef,
          photos: attached,
          reviewOnly,
          article,
          ...(url ? { url } : {}),
        });
    }
    if (
      items.length === before &&
      (recordings.length ||
        materials.length ||
        linked.length ||
        eventDecks.length ||
        cityEditorial ||
        ((filter.includeEmpty || filter.privateDraft) && (filter.slug || filter.event)))
    )
      items.push({
        ...basics,
        ...(recordings.length === 1 && recordings[0] ? { recordingRef: recordings[0].ref } : {}),
        ...(eventDecks.length === 1 && eventDecks[0] ? { deckRef: ref(eventDecks[0]) } : {}),
        article:
          eventDecks.some(
            (d) =>
              articleState(
                d,
                speakers,
                d.body.take ? selected.get(here(d.body.take))?.by : undefined,
                recordings.length === 1 ? recordings[0]?.ref : d.body.take ? here(d.body.take) : undefined,
                undefined,
                recordings.length <= 1 && eventDecks.length <= 1 ? event : undefined,
              ) === "published",
          ) ||
          (!eventDecks.length &&
            articleState(
              undefined,
              speakers,
              recordings[0]?.take?.by,
              recordings[0]?.ref,
              undefined,
              recordings.length <= 1 ? event : undefined,
            ) === "published")
            ? "published"
            : "missing",
        ready: false,
        status: !recordings.length
          ? "missing_recording"
          : eventDecks.length
            ? "choose_pair"
            : basics.links.length
              ? "check_access"
              : documents
                ? "check_document"
                : "missing_slides",
      });
  }

  return { version, candidates, held, office, here, ref, items, events, view };
}

export type RecapScanSnapshot = NonNullable<ReturnType<typeof scanRecapCandidates>>;

export function isRecapCandidateStillPublic(
  snapshot: Pick<RecapScanSnapshot, "candidates">,
  blobs: ArchiveBlobReader,
  source: RecapSource,
  phase: "delivery" | "privateDraft" | "history" = "history",
): boolean {
  return snapshot.candidates.some(
    (item) =>
      item.event === source.event &&
      item.id === source.id &&
      (!source.recordingParts ||
        (item.recording.durationMs === source.durationMs &&
          item.recording.recordingParts.length === source.recordingParts.length &&
          source.recordingParts.every(({ cid, offset }, i) => {
            const part = item.recording.recordingParts[i];
            return part?.cid === cid && part.offset === offset;
          }))) &&
      (!("presentation" in source) || source.presentation === item.deck.body.files[0]?.cid) &&
      (phase === "history" || canDraftRecap(item.article, phase === "privateDraft" && source.reviewOnly)) &&
      source.pictures.every(
        (p) =>
          p.slide !== undefined ||
          (item.photos.some(
            (f) => f.body.file.cid === p.cid && f.body.file.type === p.mime && f.body.file.size === p.size && `${f.by}~${f.key}` === p.ref,
          ) &&
            blobs.hasBlob(p.cid, p.size)),
      ),
  );
}

export interface RecapDraftSelectionOptions extends Pick<RecapScanPolicy, "city" | "manual" | "review" | "personalRule" | "cityEditorial"> {
  readonly privateDraft?: boolean | undefined;
  readonly articleOnly?: boolean | undefined;
  readonly selection?: string | undefined;
  readonly event?: string | undefined;
  readonly history: readonly RecapHistoryEntry[];
}

export function prepareRecapSession(
  city: string,
  blobs: ArchiveBlobReader,
  snapshot: Pick<RecapScanSnapshot, "held" | "office" | "here">,
  candidate: RecapCandidate,
  draft?: Pick<RecapDraftSelectionOptions, "review">,
  failed?: (error: Error) => void,
) {
  const { held, office, here } = snapshot;
  const { id, event, recording, deckRef } = candidate;
  const take = recording.take;
  const transcript = recording.transcript;
  const decodedSegs = readRecordingTranscriptSegs(blobs.readBlob, recording);
  const lines = decodedSegs.length > 0 ? usableRecapSpeech(decodedSegs, recording.durationMs) : undefined;
  const audio = lines?.length ? undefined : recording.audio;
  if (!lines?.length && !audio) return;
  if (
    draft &&
    audio &&
    (recording.parts ? recording.parts.some((part) => part.offset < 0 || !blobs.readBlob(part.cid)) : !blobs.readBlob(audio.cid))
  )
    return;
  let media: ReturnType<typeof prepareCandidatePictures>;
  try {
    media = prepareCandidatePictures(blobs.readBlob, candidate);
  } catch (err: unknown) {
    failed?.(err instanceof Error ? err : new Error("Unable to prepare the event slides."));
    return undefined;
  }
  if (!media) return;
  const flip = parseHeld(held, DeckFlips, city)
    .filter((f) => here(f.key) === deckRef && (office.includes(f.by) || f.by === candidate.deck.by))
    .sort((a, b) => b.at - a.at)[0];
  const presentation = candidate.deck.body.files[0]?.cid;
  const takeRef = candidate.deck.body.take;
  const recorded = recordedTurns(take, candidate.deck, deckRef, here, !!takeRef && here(takeRef) === recording.ref && media.slideCount > 0);
  const sync = flip?.body.src === "auto" ? recorded : (flip?.body ?? recorded);
  const turns = sync?.flips
    .filter((f) => f.t >= 0 && (sync.end === undefined || f.t < sync.end))
    .map((f) => ({ t: f.t, page: f.page > 0 && f.page <= media.slideCount ? f.page : 0 }))
    .sort((a, b) => a.t - b.t);
  const timeline = turns?.length
    ? [{ t: 0, page: 0 }, ...turns, ...(sync?.end !== undefined ? [{ t: sync.end, page: 0 }] : [])]
    : undefined;
  const speakers = new Map(take?.body.speakers?.map((s) => [s.sp, s.name]));
  const source: RecapSource = {
    id,
    event,
    from: [...new Set([recording.ref, deckRef, ...media.pictures.map((p) => p.ref)])],
    ...(presentation ? { presentation } : {}),
    ...(media.presentationFile ? { presentationFile: media.presentationFile } : {}),
    pictures: media.pictures,
    slideCount: media.slideCount,
    ...(turns?.length ? { flips: turns, ...(sync?.end !== undefined ? { flipEnd: sync.end } : {}) } : {}),
    ...(transcript ? { transcript } : {}),
    ...(recording.transcriptPatches?.length ? { transcriptPatches: recording.transcriptPatches } : {}),
    ...(recording.durationMs ? { durationMs: recording.durationMs } : {}),
    ...(!draft || draft.review ? { reviewOnly: true } : {}),
    ...(draft && recording.replacement ? { replacement: recording.replacement } : {}),
    ...(draft?.review && take?.body.translations?.length
      ? { translations: take.body.translations.map(({ lang, file }) => ({ lang, file })) }
      : {}),
    ...(audio ? { audio: audio.cid } : {}),
    ...(recording.recordingParts.length ? { recording: take ? `${take.by}~tape-${take.key}` : recording.ref } : {}),
    recordingParts: recording.recordingParts,
    ...((!draft || audio) && recording.parts ? { parts: recording.parts } : {}),
  };

  const details = {
    event,
    recordingRef: recording.ref,
    eventTitle: candidate.eventTitle,
    agendaSpeakers: candidate.agendaSpeakers,
    eventStart: candidate.eventStart,
    eventEnd: candidate.eventEnd,
    archivePath: candidate.path,
    session: recording.title,
    slides: candidate.deck.body.title,
    ...(recording.replacement &&
      (draft ? { replacement: recording.replacement } : { originalRecordingRef: recording.replacement.original })),
    ...(media.deckPath ? { deckPath: media.deckPath, slideCount: media.slideCount } : {}),
    ...(recording.durationMs ? { recordingDurationMs: recording.durationMs } : {}),
    pictures: media.visuals,
  };
  const speech = {
    audio: audio ? { cid: audio.cid, mime: audio.type } : undefined,
  };
  return {
    source,
    media,
    details,
    speech,
    transcriptLines: lines?.length ? buildTranscriptPromptLines(lines, timeline, speakers) : undefined,
  };
}

export function selectRecapDraft(
  snapshot: RecapScanSnapshot,
  opts: RecapDraftSelectionOptions,
  blobs: ArchiveBlobReader,
  previous?: RecapSource,
): RecapDraftInput | undefined {
  const { version, candidates } = snapshot;
  const { manual, selection } = opts;
  const automatic = opts.cityEditorial || opts.personalRule;
  const privateDraft = !!(opts.privateDraft && manual && opts.review && !automatic);
  let deckFailure: Error | undefined;
  for (const candidate of candidates) {
    const { id, recording, deckRef } = candidate;
    if (
      previous &&
      id !== previous.id &&
      (recording.ref !== previous.from[0] ||
        (deckRef !== previous.from[1] && (previous.presentation || previous.pictures.some((p) => p.slide))))
    )
      continue;
    if ((selection && id !== selection) || (opts.event && opts.event !== candidate.event)) continue;
    if (candidate.url || !canDraftRecap(candidate.article, privateDraft)) continue;
    if (automatic && (candidate.reviewOnly || !recording.recordingParts.length)) continue;
    if (opts.personalRule && !manual && !candidate.deck.body.files.length) continue;
    const past = opts.history.filter((h) => h.id === id);
    if (past.length && (!manual || past.some((h) => h.state !== "failed" && h.state !== "stopped"))) continue;
    if (selection && missingMediaFiles(blobs, opts.cityEditorial, recording, candidate.deck)) continue;
    const session = prepareRecapSession(opts.city, blobs, snapshot, candidate, opts, (error) => {
      deckFailure = error;
    });
    if (!session) continue;
    const { source, details, speech, transcriptLines, media } = session;
    const material = JSON.stringify({ ...details, transcript: transcriptLines, ...speech }, null, 2);
    return {
      source,
      published: candidate.article === "published",
      material,
      title: candidate.eventTitle,
      attachments: [{ name: "session.json", mime: "application/json", text: material }, ...media.attachments],
      version,
      attempt: past.length + 1,
    };
  }
  if (deckFailure) throw deckFailure;
  return;
}
