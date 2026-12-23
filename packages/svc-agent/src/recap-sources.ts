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
  eventCredits,
  type FileMaterial,
  googleSlidesShortcut,
  groupBy,
  type Item,
  inferPresentationSlides,
  isCitySelfCredit,
  isPublicCalendarEvent,
  LIVE_GRACE_MS,
  Materials,
  paginateEventItems,
  parseHeld,
  presentationFile,
  presentationLink,
  type RecapPicture,
  type RecapPresentationFile,
  type RecapSource,
  readDeckArticle,
  readTranslation,
  recordCodeMap,
  recordingBreaks,
  recordSlug,
  resolveCityDid,
  resolveCityRef,
  resolveRecordSlug,
  type Take,
  Takes,
  type TranscriptGap,
  type TranscriptSeg,
  turnsForDeck,
  v02FromHeld,
} from "@pol/app-kit";
import { CITY_CARD_TYPE } from "@pol/contract/city";
import type { Storage } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import { SEAT_STEP_TYPES } from "@pol/zu";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";
import { decodeStoredTranscriptSegs, parseTextTranscriptToFile } from "./deck-audio.ts";
import { usableRecapSpeech } from "./recap-quality.ts";
import { buildTranscriptPromptLines, slideSample } from "./recap-transcript.ts";
import { RecapWait, WaitReason } from "./recap-wait.ts";
import { hasStoredBlob, readStoredBlob } from "./record-scope.ts";
import { detectMediaMime } from "./tools.ts";

export { RecapWait };

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

type FileEntry = FileMaterial["file"];
type Slides = Pick<DeckMaterial, "files" | "title" | "event" | "take" | "sharer" | "from"> & { readonly pages?: number };
interface Recording {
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
interface Candidate {
  readonly id: string;
  readonly event: string;
  readonly eventTitle: string;
  readonly agendaSpeakers: readonly string[];
  readonly eventStart: number;
  readonly eventEnd: number;
  readonly path: string;
  readonly recording: Recording;
  readonly deck: Item<Slides>;
  readonly deckRef: string;
  readonly article: "published" | "missing" | "unavailable";
  readonly reviewOnly: boolean;
  readonly url?: string;
  readonly photos: readonly Item<FileMaterial>[];
}
interface RecapInput {
  readonly source: RecapSource;
  readonly published: boolean;
  readonly title: string;
  readonly material: string;
  readonly attachments: readonly { name: string; mime: string; text?: string; cid?: string; skipModel?: boolean }[];
  readonly version: string;
  readonly attempt: number;
}
interface RecapOptions {
  readonly storage: Storage;
  readonly city: string;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly now: number;
  readonly delay: number;
  readonly since: number;
  readonly manual: boolean;
  readonly review?: boolean;
  readonly privateDraft?: boolean;
  readonly articleOnly?: boolean;
  readonly personalRule?: string;
  readonly cityEditorial?: boolean;
  readonly selection?: string | undefined;
  readonly history: readonly { id: string; state: string; from?: readonly string[] }[];
  readonly event?: string | undefined;
}

const watchedTypes = [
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
export function mergeTranscriptSegs(
  baseBytes: Uint8Array | undefined,
  patchBytesList: readonly (Uint8Array | undefined)[],
): TranscriptSeg[] {
  const segMap = new Map<number, TranscriptSeg>();
  for (const seg of decodeStoredTranscriptSegs(baseBytes) ?? []) {
    if (seg.text.trim() !== "") segMap.set(seg.t, seg);
  }
  for (const patchBytes of patchBytesList) {
    if (!patchBytes) continue;
    for (const seg of readTranslation(patchBytes)?.segs ?? []) {
      if (seg.text.trim() !== "" && !segMap.has(seg.t)) {
        segMap.set(seg.t, { t: seg.t, d: 2000, sp: "1", text: seg.text });
      }
    }
  }
  return [...segMap.values()].sort((a, b) => a.t - b.t);
}

function readRecordingTranscriptSegs(storage: Storage, recording: Pick<Recording, "transcript" | "transcriptPatches">): TranscriptSeg[] {
  const baseBytes = readStoredBlob(storage, recording.transcript);
  const patchBytes = (recording.transcriptPatches ?? []).map((cid) => readStoredBlob(storage, cid));
  return mergeTranscriptSegs(baseBytes, patchBytes);
}

export function recapVersion(storage: Storage, city: string): string {
  return watchedTypes.map((type) => storage.catalog.version(city, type)).join(",");
}
export function pdfBoxAspectRatio(bytes: Uint8Array): number | undefined {
  if (detectMediaMime(bytes) !== "application/pdf") return;
  const sampleLimit = 262_144;
  const decoder = new TextDecoder("latin1");
  const text =
    bytes.byteLength <= sampleLimit * 2
      ? decoder.decode(bytes)
      : `${decoder.decode(bytes.subarray(0, sampleLimit))}\n${decoder.decode(bytes.subarray(bytes.byteLength - sampleLimit))}`;
  const boxRe =
    /\/(CropBox|MediaBox)\s*\[\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\]/g;
  let mediaRatio: number | undefined;
  for (const match of text.matchAll(boxRe)) {
    const rawW = Math.abs(Number(match[4]) - Number(match[2]));
    const rawH = Math.abs(Number(match[5]) - Number(match[3]));
    if (!(rawW > 0 && rawH > 0)) continue;
    const around = text.slice(Math.max(0, (match.index ?? 0) - 240), Math.min(text.length, (match.index ?? 0) + 240));
    const rotateMatch = /\/Rotate\s+(-?\d+)\b/.exec(around);
    const rot = rotateMatch ? ((Number(rotateMatch[1]) % 360) + 360) % 360 : 0;
    const swapped = rot === 90 || rot === 270;
    const w = swapped ? rawH : rawW;
    const h = swapped ? rawW : rawH;
    const ratio = w / h;
    if (match[1] === "CropBox") return ratio;
    if (mediaRatio === undefined) mediaRatio = ratio;
  }
  return mediaRatio;
}

function documentRole(storage: Storage, { file, title, pages, cover, w, h }: FileMaterial) {
  let width = cover?.w ?? w;
  let height = cover?.h ?? h;
  if (!width || !height) {
    const bytes = readStoredBlob(storage, file.cid);
    width = bytes && pdfBoxAspectRatio(bytes);
    height = width ? 1 : undefined;
  }
  return classifyDocumentRole({ title, fileName: file.name, mime: file.type, pages, width, height });
}

const isSlides = (file: FileEntry) => presentationFile(file) !== undefined;
const rasterExtensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
]);
function photo(storage: Storage, file: FileEntry, ref: string, slide?: number): RecapPicture | undefined {
  const bytes = readStoredBlob(storage, file.cid);
  if (!bytes || !rasterExtensions.has(file.type) || detectMediaMime(bytes) !== file.type) return;
  return { cid: file.cid, mime: file.type, size: bytes.byteLength, ref, ...(slide !== undefined ? { slide } : {}) };
}

async function preparePictures(
  opts: Pick<RecapOptions, "storage">,
  candidate: Candidate,
): Promise<
  | {
      readonly pictures: RecapPicture[];
      readonly visuals: object[];
      readonly attachments: { name: string; cid: string; mime: string; skipModel: true }[];
      readonly slideCount: number;
      readonly presentationFile?: RecapPresentationFile;
      readonly deckPath?: string;
    }
  | undefined
> {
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
    const pic = photo(opts.storage, p.body.file, `${p.by}~${p.key}`);
    if (pic) add(pic, { photo: p.body.title, description: p.body.about });
  }
  const remainingPages = 240 - pictures.length;
  const first = deck.body.files[0];
  if (candidate.url) {
    return;
  }
  if (first && isSlides(first)) {
    const bytes = readStoredBlob(opts.storage, first.cid);
    if (!bytes) return;
    const format = presentationFile(first);
    if (format === "pdf" && detectMediaMime(bytes) !== "application/pdf") return;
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
      },
      deckPath: `/workspace/inputs/${name}`,
    };
  }
  if (!deck.body.files.length && deckRef === candidate.recording.ref) return { pictures, visuals, attachments, slideCount: 0 };
  const pages = deck.body.files.map((file, i) => ({ file, slide: i + 1 }));
  for (const { file, slide } of slideSample(pages, remainingPages)) {
    const pic = photo(opts.storage, file, deckRef, slide);
    if (!pic) return;
    add(pic, { slide, name: file.name });
  }
  if (!pictures.some((p) => p.slide)) throw new Error("This presentation has no readable slides.");
  return { pictures, visuals, attachments, slideCount };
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
  readonly article: Candidate["article"];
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

function uniqueSession(items: readonly EventEntry[], target: RecapWait) {
  const matching = items.filter((row) => matchesRecap({ ...row, event: row.ref }, target));
  return matching.length === 1 ? matching[0] : undefined;
}

export type EditorialScan = Pick<RecapOptions, "storage" | "city" | "now" | "since" | "is">;
type ScanOptions = EditorialScan &
  Pick<RecapOptions, "delay" | "manual" | "review" | "personalRule" | "cityEditorial"> &
  Partial<Pick<RecapOptions, "history">>;
interface Search {
  readonly slug?: string | undefined;
  readonly includeEmpty?: boolean;
  readonly event?: string | undefined;
  readonly allowTranscriptOnly?: boolean;
  readonly privateDraft?: boolean;
}

function canDraft(article: Candidate["article"], privateDraft = false) {
  return article === "missing" || (privateDraft && article === "published");
}

function recordedTurns(take: Take | undefined, deck: Item<Slides>, key: string, here: (ref: string) => string, allowLabel = false) {
  const file = deck.body.files[0]?.cid;
  const turns = turnsForDeck(take?.body.turns, file, (ref) => here(ref) === key);
  return turns?.deck || (file && turns?.src === file) || allowLabel ? turns : undefined;
}

function missingFiles({ storage, cityEditorial }: ScanOptions, recording: Recording, deck: Item<Slides>) {
  return (
    (cityEditorial && recording.recordingParts.some((part) => !hasStoredBlob(storage, part.cid))) ||
    deck.body.files.some((f) => !hasStoredBlob(storage, f.cid, f.size)) ||
    (recording.parts
      ? recording.parts.some((p) => !hasStoredBlob(storage, p.cid))
      : !!recording.audio && !hasStoredBlob(storage, recording.audio.cid, recording.audio.size))
  );
}

const MAX_SESSION_PHOTOS = 36;
export async function recapCandidates(opts: ScanOptions, filter: Search = {}, photosFor: "current" | "schedule" | RecapSource = "current") {
  const { storage, city, now, delay, manual, since } = opts;
  const version = recapVersion(storage, city);
  const { reader, queryMany } = createStorageCityReader(storage, city, now);
  let incomplete = false;
  const checked: typeof reader.query = async (query) => {
    const rows = await reader.query(query);
    if (rows.some((row) => row.header.body !== null && row.body === undefined)) incomplete = true;
    return rows;
  };
  const cityReader = opts.cityEditorial ? { query: checked, localQuery: checked } : reader;
  const { view } = await loadFoldedCityView(storage, cityReader, city, city, city, opts.is);
  if (view.closed !== undefined || incomplete) return;
  const held = await queryMany([
    { to: city, type: "ev/*" },
    { to: city, type: "sola/auto" },
    { to: city, type: "sola/account" },
    { to: city, type: "arc/*" },
    { to: city, type: "tape/take" },
    { to: city, by: city, type: "v02/link" },
  ]);
  if (opts.cityEditorial && held.some((row) => row.body === undefined && watchedTypes.includes(row.header.type))) return;
  const old = v02FromHeld(held, city);
  const here = (value: string) => resolveCityRef(view, old.here(value));
  const ref = (item: { by: string; key: string }) => here(`${item.by}~${item.key}`);
  const calendar = calendarFromHeld(held, view, old);
  const events = calendar
    .filter(
      (e) =>
        e.standing === "on" &&
        !e.archived &&
        isPublicCalendarEvent(e) &&
        e.body.end > e.body.start &&
        (!opts.cityEditorial || (e.body.end > since && (e.body.state !== "live" || now > Math.max(e.body.end, e.at) + LIVE_GRACE_MS))) &&
        (!opts.personalRule ||
          (e.body.end > since && (opts.personalRule === "*" || e.body.title.toLowerCase().includes(opts.personalRule.toLowerCase())))) &&
        e.body.end + delay * 60_000 <= now,
    )
    .sort((a, b) => b.body.end - a.body.end || a.ref.localeCompare(b.ref));
  if (!events.length) return;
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
  const placements = archivePublicPlacements(held, view, calendar, here);
  const published = (item: Item<{ private?: boolean; event?: string }>) =>
    !item.pending && !item.archived && !item.body.private && placements(resolveCityDid(view, item.by), [ref(item)], item.body.event);
  const visibleItems = archiveFromHeld(held, view, old).filter(published);
  const visibleCids = new Set(visibleItems.map((item) => item.cid));
  const restricted = new Set(
    parseHeld(held, Materials, city)
      .filter((item) => item.key.startsWith("tape-") && !visibleCids.has(item.cid))
      .map((item) => here(`${item.by}~${item.key.slice(5)}`)),
  );
  const takes = old
    .with(Takes, parseHeld(held, Takes, city))
    .filter(
      (take) =>
        !take.archived &&
        !take.pending &&
        (!opts.cityEditorial || (take.body.end !== undefined && take.body.end > take.body.start)) &&
        !restricted.has(ref(take)) &&
        (!take.body.end || take.body.end <= now) &&
        placements(resolveCityDid(view, take.by), [ref(take), `${take.by}~tape-${take.key}`], take.body.event, Takes.type),
    );
  const decks = archiveDecksFromHeld(held, view, old).filter(published);
  function byLink<T>(rows: readonly T[], link: (item: T) => string | undefined) {
    return groupBy(
      rows.filter((row) => link(row)),
      (row) => here(link(row)!),
    );
  }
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
  const parsedArticles = archiveArticlesFromHeld(held, view, old).filter(published);
  const articles = byLink(parsedArticles, (item) => item.body.deck);
  const standalone = parsedArticles.filter((art) => !art.body.deck?.trim() && articleWorkKind(art.body) === "recap");
  const standaloneRecapsByEvent = byLink(standalone, (art) => art.body.event);
  const standaloneRecapsBySource = groupBy(
    standalone.flatMap((article) => (article.body.from ?? []).map((source) => ({ source: here(source), article }))),
    (row) => row.source,
  );
  const residents = new Set(view.residents);
  const articleState = (
    deck: Item<Slides> | undefined,
    hosts: ReadonlySet<string>,
    recorder?: string,
    recordingRef?: string,
    originalRecordingRef?: string,
    singleSessionEvent?: string,
  ): Candidate["article"] => {
    let state: Candidate["article"] = "missing";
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
      const data = readStoredBlob(storage, article.body.file);
      if (data && readDeckArticle(data)) return "published";
      state = "unavailable";
    }
    return state;
  };
  const eventFiles = groupBy(
    archiveFilesFromHeld(held, view, old).flatMap((file) => (published(file) || []).map((event) => ({ event: here(event.ref), file }))),
    (row) => row.event,
  );
  const eventSlides = byLink(decks, (x) => x.body.event);
  const recordingSlides = byLink(decks, (x) => (!x.body.event ? x.body.take : undefined));
  const eventRecordings = byLink(takes, (x) => x.body.event);
  const cityGapPatches = byLink(
    old
      .with(ArchiveTranslations, parseHeld(held, ArchiveTranslations, city))
      .filter((tr) => !tr.archived && !tr.pending && tr.by === city && !tr.body.lang.trim())
      .sort((a, b) => a.at - b.at || a.cid.localeCompare(b.cid)),
    (tr) => tr.body.take,
  );
  const unbound = new Map(takes.filter((t) => !t.body.event).map((t) => [ref(t), t]));
  const candidates: Candidate[] = [];
  const history = typeof photosFor === "object" ? photosFor : undefined;
  for (const ev of events) {
    if (filter.slug && selectedEvent !== ev) continue;
    const event = here(ev.ref);
    if (filter.event && event !== filter.event) continue;
    const hosts = opts.cityEditorial ? (ev.hosts ?? [ev.host]) : [ev.host, ...(ev.hosts ?? [])];
    const speakers = new Set([...office, ...hosts].map((did) => resolveCityDid(view, did)));
    const trusted = (item: { by: string }) => speakers.has(resolveCityDid(view, item.by));
    const readable = (item: { by: string }) => trusted(item) || opts.review === true;
    const materials = (eventFiles.get(event) ?? []).map(({ file }) => file).filter(readable);
    const original = history && materials.find((f) => ref(f) === history.from[1] && f.body.kind === "file" && isSlides(f.body.file));
    const linked = (eventLinks.get(event) ?? []).filter(readable);
    const eventDecks: Item<Slides>[] = (eventSlides.get(event) ?? []).filter(readable);
    const selected = new Map((eventRecordings.get(event) ?? []).filter(readable).map((t) => [ref(t), t]));
    for (const d of eventDecks) {
      const take = d.body.take && unbound.get(here(d.body.take));
      if (take && readable(take) && (take.by === d.by || office.includes(d.by))) selected.set(ref(take), take);
    }
    const recordings: Recording[] = [];
    for (const [key, take] of selected) {
      const ordered = [...(take.body.parts ?? [])].sort((a, b) => a.t0 - b.t0 || a.n - b.n);
      const allParts = take.body.end ? ordered : [];
      const durationMs = allParts.reduce((max, p) => Math.max(max, p.t0 + p.dur), 0);
      const tx = readStoredBlob(storage, take.body.text?.file);
      const patches = (cityGapPatches.get(key) ?? []).filter(
        (tr) => !(take.by === city && take.key.startsWith("venue-take-") && tr.at < take.at),
      );
      const patchBytes: Uint8Array[] = [];
      const appliedPatchCids: string[] = [];
      for (const patch of patches) {
        const bytes = readStoredBlob(storage, patch.body.file);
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
        if (!bodyCidStr || !parsed?.segs.length || !readStoredBlob(storage, bodyCidStr)) continue;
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
      if (format === "pdf" && documentRole(storage, f.body) === "file") {
        documents++;
        continue;
      }
      if (format === "gslides") {
        formats.push(format);
        const bytes = readStoredBlob(storage, f.body.file.cid);
        const url = bytes && googleSlidesShortcut(bytes);
        if (url) linksById.set(ref(f), url);
        continue;
      }
      eventDecks.push({
        ...f,
        body: { title: f.body.title, files: [f.body.file], ...(f.body.pages ? { pages: f.body.pages } : {}), event },
      });
    }
    if (!eventDecks.length && opts.review) {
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
    const sessions: Item<Slides>[] =
      opts.review && !eventDecks.length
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
      const slideLessSession = Boolean(opts.review && !eventDecks.length && explicit === recording?.ref);
      if (!recording || (!deck.body.files.length && !url && !slideLessSession && deckRef !== recording.ref)) continue;
      if (
        opts.review &&
        recording.incomplete &&
        recording.breaks?.length &&
        (recording.transcript || recording.transcriptPatches?.length)
      ) {
        const original = recording;
        const segs = readRecordingTranscriptSegs(storage, recording);
        if (segs.length > 0) {
          const aligned = recordings.flatMap((other) => {
            if (
              other.incomplete ||
              !other.take ||
              !other.durationMs ||
              (!other.transcript && !other.transcriptPatches?.length) ||
              !other.recordingParts.length ||
              !other.recordingParts.every((p) => hasStoredBlob(storage, p.cid))
            )
              return [];
            const lines = readRecordingTranscriptSegs(storage, other);
            if (!lines.length) return [];
            const offsetMs = alignmentOffset(segs, lines, original.breaks ?? []);
            if (offsetMs === undefined || offsetMs < -1000 || other.durationMs + 1000 < (original.durationMs ?? 0) + offsetMs) return [];
            return [{ ...other, replacement: { original: original.ref, offsetMs } }];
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
        opts.history?.some(({ from, id }) => {
          if (from?.[0] !== recording.ref || from[1] !== deckRef) return false;
          const photos = priorPhotos(from);
          return sessionId(photos) === id || (!!recordingDigest && sessionId(photos, true) === id);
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
      const draftable = canDraft(article, filter.privateDraft);
      const missingMedia = missingFiles(opts, recording, deck);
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
        ready: !needsConfirmation && !url && !missingMedia && !recording.incomplete && draftable && !(opts.cityEditorial && reviewOnly),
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
        opts.cityEditorial ||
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
  const snapshot = { version, candidates, held, office, here, ref, items, events, view };
  const prepare = async (
    event: string,
    selection: string,
    history: RecapOptions["history"],
    articleOnly = false,
  ): Promise<RecapInput | undefined> => {
    if (!selection || !event || version !== recapVersion(storage, city)) return;
    return draftFrom(snapshot, { ...opts, event, selection, history, articleOnly, privateDraft: filter.privateDraft === true });
  };
  return { ...snapshot, prepare };
}

type SourceReader = Pick<RecapOptions, "city" | "storage" | "now" | "is">;
export type PrepareArticle = (articleOnly: boolean) => Promise<RecapInput | undefined>;

export async function eventMaterials(
  opts: SourceReader,
  filter: Search & { readonly stage?: boolean; readonly recording?: string; readonly deck?: string },
) {
  const snapshot = await recapCandidates({ ...opts, since: 0, delay: 0, manual: true, review: true }, filter);
  const matches = (recording?: string, deck?: string) =>
    (!filter.recording || recording === filter.recording) && (!filter.deck || deck === filter.deck);
  const items = snapshot?.items.filter((item) => matches(item.recordingRef, item.deckRef)) ?? [];
  const page = { ...paginateEventItems(items, 12, undefined), total: items.length };
  const selected = items.length === 1 && items[0]?.ready ? items[0] : undefined;
  const session = selected?.session;
  const prepare: PrepareArticle | undefined =
    filter.privateDraft && selected && session && snapshot
      ? (articleOnly) => snapshot.prepare(selected.ref, session, [], articleOnly)
      : undefined;
  if (!filter.stage || !snapshot) return { ...page, staged: undefined, prepare };
  const candidates = snapshot.candidates.filter((item) => matches(item.recording.ref, item.deckRef));
  return { ...page, prepare, staged: await stageEventMaterialsForChat(opts, { ...snapshot, candidates }) };
}

export async function recapStillPublic(
  opts: Pick<RecapOptions, "storage" | "city" | "now" | "is">,
  source: RecapSource,
  phase: "delivery" | "privateDraft" | "history" = "history",
): Promise<boolean> {
  const snapshot = await recapCandidates(
    { ...opts, delay: 0, since: 0, manual: false, review: source.reviewOnly === true },
    { event: source.event },
    phase === "history" ? source : "current",
  );
  return (
    !!snapshot &&
    snapshot.version === recapVersion(opts.storage, opts.city) &&
    snapshot.candidates.some(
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
        (phase === "history" || canDraft(item.article, phase === "privateDraft" && source.reviewOnly)) &&
        source.pictures.every(
          (p) =>
            p.slide !== undefined ||
            (item.photos.some(
              (f) =>
                f.body.file.cid === p.cid && f.body.file.type === p.mime && f.body.file.size === p.size && `${f.by}~${f.key}` === p.ref,
            ) &&
              hasStoredBlob(opts.storage, p.cid, p.size)),
        ),
    )
  );
}

interface RecapRefresh {
  readonly waitingFor?: RecapWait | undefined;
  readonly allowTranscriptOnly?: boolean;
  readonly waitOnMissing?: boolean;
}

export function nextRecap(input: RecapOptions, previous?: RecapSource): Promise<RecapInput | undefined>;
export function nextRecap(
  input: RecapOptions,
  previous: RecapSource | undefined,
  refresh: RecapRefresh,
): Promise<RecapInput | RecapWait | undefined>;
export async function nextRecap(
  input: RecapOptions,
  previous?: RecapSource,
  refresh?: RecapRefresh,
): Promise<RecapInput | RecapWait | undefined> {
  const waiting = refresh?.waitingFor;
  if (input.cityEditorial && (!input.event || (!input.selection && !waiting) || (previous && input.event !== previous.event))) return;
  if (waiting && ((input.event && waiting.event !== input.event) || (previous && waiting.event !== previous.event))) return;
  const opts = input.cityEditorial ? { ...input, review: true } : input;
  const snapshot = await recapCandidates(
    opts,
    {
      event: waiting?.event ?? previous?.event ?? opts.event,
      privateDraft: opts.privateDraft === true,
      includeEmpty: !!refresh,
      allowTranscriptOnly: !!refresh?.allowTranscriptOnly,
    },
    previous || opts.selection || opts.review || waiting ? "current" : "schedule",
  );
  if (!snapshot || snapshot.version !== recapVersion(opts.storage, opts.city)) return;
  const { version, items } = snapshot;
  let selection = opts.selection;
  if (waiting) {
    const row = uniqueSession(items, waiting);
    if (!row) return;
    if (pendingMaterials(row) || row.status === "transcript_only") return waiting;
    if (!row.ready || !row.session || (selection && row.session !== selection)) return;
    if (waiting.failedAudio && previous?.id === row.session) return waiting;
    selection = row.session;
  }
  const draft = await draftFrom(snapshot, { ...opts, selection }, waiting ? undefined : previous);
  if (draft) return draft;
  if (previous && !waiting && refresh?.waitOnMissing && recapVersion(opts.storage, opts.city) === version) {
    const row = uniqueSession(items, { ...recapReferences(previous), status: "missing_files" });
    return row && pendingMaterials(row);
  }
  return;
}

async function draftFrom(snapshot: SessionSnapshot, opts: RecapOptions, previous?: RecapSource): Promise<RecapInput | undefined> {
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
    if (candidate.url || !canDraft(candidate.article, privateDraft)) continue;
    if (automatic && (candidate.reviewOnly || !recording.recordingParts.length)) continue;
    if (opts.personalRule && !manual && !candidate.deck.body.files.length) continue;
    const past = opts.history.filter((h) => h.id === id);
    if (past.length && (!manual || past.some((h) => h.state !== "failed" && h.state !== "stopped"))) continue;
    if (selection && missingFiles(opts, recording, candidate.deck)) continue;
    const session = await prepareSession(opts, snapshot, candidate, opts, (error) => {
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

type SessionSnapshot = Omit<NonNullable<Awaited<ReturnType<typeof recapCandidates>>>, "prepare">;

async function prepareSession(
  { storage, city }: SourceReader,
  { held, office, here }: SessionSnapshot,
  candidate: Candidate,
  draft?: RecapOptions,
  failed?: (error: Error) => void,
) {
  const { id, event, recording, deckRef } = candidate;
  const take = recording.take;
  const transcript = recording.transcript;
  const decodedSegs = readRecordingTranscriptSegs(storage, recording);
  const lines = decodedSegs.length > 0 ? usableRecapSpeech(decodedSegs, recording.durationMs) : undefined;
  const audio = lines?.length ? undefined : recording.audio;
  if (!lines?.length && !audio) return;
  if (
    draft &&
    audio &&
    (recording.parts
      ? recording.parts.some((part) => part.offset < 0 || !readStoredBlob(storage, part.cid))
      : !readStoredBlob(storage, audio.cid))
  )
    return;
  const media = await preparePictures({ storage }, candidate).catch((err: unknown) => {
    failed?.(err instanceof Error ? err : new Error("Unable to prepare the event slides."));
    return undefined;
  });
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

async function stageEventMaterialsForChat(opts: SourceReader, snapshot: SessionSnapshot) {
  const { storage } = opts;
  for (const candidate of snapshot.candidates) {
    if (candidate.url) continue;
    const session = await prepareSession(opts, snapshot, candidate);
    if (!session) continue;
    const { source, details, media, transcriptLines, speech } = session;
    const encoder = new TextEncoder();
    const files: { path: string; bytes: Uint8Array }[] = [];
    const transcriptPath = transcriptLines?.length ? "/workspace/inputs/transcript.txt" : undefined;
    if (transcriptLines?.length) {
      files.push({ path: "inputs/transcript.txt", bytes: encoder.encode(transcriptLines.join("\n")) });
    }
    for (const att of media.attachments) {
      const attBytes = readStoredBlob(storage, att.cid);
      if (attBytes) files.push({ path: `inputs/${att.name}`, bytes: attBytes });
    }
    const sessionJson = JSON.stringify(
      {
        ...details,
        deckRef: candidate.deckRef,
        slideCount: media.slideCount,
        ...(transcriptPath ? { transcriptPath } : {}),
        ...speech,
      },
      null,
      2,
    );
    files.unshift({ path: "inputs/session.json", bytes: encoder.encode(sessionJson) });
    return {
      source,
      files,
      summary: {
        sessionPath: "/workspace/inputs/session.json",
        ...(media.deckPath ? { deckPath: media.deckPath } : {}),
        ...(transcriptPath ? { transcriptPath } : {}),
        photoCount: media.pictures.filter((p) => !p.slide).length,
        slideCount: media.slideCount,
        hasAudioToTranscribe: Boolean(candidate.recording.audio),
        stagedFiles: files.map((f) => `/workspace/${f.path}`),
      },
    };
  }
  return;
}
