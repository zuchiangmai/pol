import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ArcConnects,
  alignmentOffset,
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  archivePublicAccess,
  articleWorkKind,
  calendarFromHeld,
  classifyArchiveTextItem,
  DeckArticles,
  DeckFlips,
  type DeckMaterial,
  eventCredits,
  type FileMaterial,
  googleSlidesShortcut,
  Hidden,
  type Item,
  inferPresentationSlides,
  isCitySelfCredit,
  LIVE_GRACE_MS,
  Marks,
  Materials,
  parseHeld,
  presentationFile,
  presentationLink,
  type RecapPicture,
  type RecapPresentationFile,
  type RecapSource,
  readDeckArticle,
  readTranscript,
  recordCodeMap,
  recordingBreaks,
  recordSlug,
  resolveCityDid,
  resolveCityRef,
  resolveRecordSlug,
  type Take,
  Takes,
  type TranscriptGap,
  v02FromHeld,
} from "@pol/app-kit";
import type { CityView } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import type { Storage } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import { Cid, DRISL, toHex } from "@pol/zu";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";
import { decodeStoredTranscriptSegs, parseTextTranscriptToFile } from "./deck-audio.ts";
import { checkRecapSpeech, draftOmissions } from "./recap-quality.ts";
import { buildTranscriptPromptLines, slideSample } from "./recap-transcript.ts";
import { RecapWait, WaitReason } from "./recap-wait.ts";
import { detectMediaMime } from "./tools.ts";

export { RecapWait };

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function blobLocation(storage: Storage, cid: Cid) {
  return join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
}

export function hasStoredBlob(storage: Storage, raw: string, expected?: number) {
  try {
    const cid = Cid.parse(raw);
    if (cid.codec === DRISL) return !!readStoredBlob(storage, raw);
    const file = statSync(blobLocation(storage, cid));
    return file.isFile() && file.size > 0 && (expected === undefined || file.size === expected);
  } catch {
    return false;
  }
}

export function readStoredBlob(storage: Storage, rawCid: string | undefined): Uint8Array | undefined {
  if (!rawCid) return undefined;
  let parsedCid: Cid;
  try {
    parsedCid = Cid.parse(rawCid.trim());
  } catch {
    return undefined;
  }
  if (parsedCid.codec === DRISL) {
    const bytes = storage.block(parsedCid);
    return bytes && parsedCid.matches(bytes) ? bytes : undefined;
  }
  try {
    const blobFile = blobLocation(storage, parsedCid);
    const bytes = readFileSync(blobFile);
    return parsedCid.matches(bytes) ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export function publicRecordings(held: readonly HeldRecord[], view: CityView, v02: ReturnType<typeof v02FromHeld>) {
  const publicItems = new Set(archiveFromHeld(held, view, v02).map((item) => item.cid));
  const accepts = archivePublicAccess(held, view, calendarFromHeld(held, view, v02), (key) => resolveCityRef(view, v02.here(key)));
  const restrictedTakes = new Set(
    parseHeld(held, Materials, view.did)
      .filter((item) => item.key.startsWith("tape-") && !publicItems.has(item.cid))
      .map((item) => `${item.by}~${item.key.slice(5)}`),
  );
  return v02.with(Takes, parseHeld(held, Takes, view.did)).filter((take) => {
    const ref = `${take.by}~${take.key}`;
    return (
      !take.archived &&
      !restrictedTakes.has(ref) &&
      accepts(resolveCityDid(view, take.by), [ref, `${take.by}~tape-${take.key}`], take.body.event, Takes.type)
    );
  });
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
  readonly material: string;
  readonly attachments: readonly { name: string; cid: string; mime: string }[];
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
  readonly keepBlob?: (
    bytes: Uint8Array,
    mime: string,
  ) => Promise<{ readonly cid: string; readonly size: number }> | { readonly cid: string; readonly size: number };
  readonly event?: string | undefined;
}

function inPeriod(start: number, now: number, period: string | undefined, tz?: string): boolean {
  if (!period) return true;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    return false;
  }
  const day = (n: number) => {
    const fields = fmt.formatToParts(n);
    const get = (k: string) => Number(fields.find((f) => f.type === k)?.value);
    return Date.UTC(get("year"), get("month") - 1, get("day"));
  };
  const today = day(now);
  const event = day(start);
  if (period === "today") return event === today;
  if (period === "yesterday") return today - event === 86_400_000;
  const delta = (today - event) / 86_400_000 - ((new Date(today).getUTCDay() + 6) % 7);
  return period === "lastWeek" ? delta > 0 && delta <= 7 : delta <= 0 && delta > -7;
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
  "tape/take",
  "v02/link",
  "city/role",
  "city/card",
];
export function recapVersion(storage: Storage, city: string): string {
  return watchedTypes.map((type) => storage.catalog.version(city, type)).join(",");
}
const SLIDE_PDF_HINT = /\.(?:pptx?|key)\.pdf$|\b(?:slides?|presentation|deck|pptx?|keynote)\b|课件|幻灯片/i;
const TRANSCRIPT_PDF_HINT = /\b(?:transcript|subtitles?|captions?|minutes)\b|逐字稿|字幕文稿|字幕|纪要/i;

export function pdfBoxAspectRatio(bytes: Uint8Array): number | undefined {
  if (bytes.byteLength < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46 || bytes[4] !== 0x2d) {
    return undefined;
  }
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

export function isSlidePdf(
  file: { readonly name?: string; readonly type?: string },
  title: string,
  bytes?: Uint8Array,
  pages?: number,
): boolean {
  const label = `${title} ${file.name ?? ""}`.trim();
  const hinted = SLIDE_PDF_HINT.test(label);
  const transcriptNamed = TRANSCRIPT_PDF_HINT.test(label) && !/\.(?:pptx?|key)\.pdf$/i.test(file.name ?? "");
  if (bytes) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.byteLength, 16_384)));
    const isSkia = /Skia\/PDF/i.test(head);
    const ratio = pdfBoxAspectRatio(bytes);
    if (ratio !== undefined) {
      if (ratio < 1) return false;
      if (ratio >= 1.25) return !transcriptNamed;
      return hinted && !isSkia && !transcriptNamed;
    }
    if (isSkia) return false;
    if (hinted) return !transcriptNamed;
    if ((pages ?? 0) >= 2 && !transcriptNamed) return true;
  }
  return hinted && !transcriptNamed;
}

const isSlides = (file: FileEntry) => presentationFile(file) !== undefined;
const isPhoto = (file: FileEntry) => /^image\/(jpeg|png|webp|gif)$/.test(file.type);
function photo(storage: Storage, file: FileEntry, ref: string, slide?: number): RecapPicture | undefined {
  const bytes = readStoredBlob(storage, file.cid);
  if (!bytes || !isPhoto(file) || detectMediaMime(bytes) !== file.type) return;
  return { cid: file.cid, mime: file.type, size: bytes.byteLength, ref, ...(slide !== undefined ? { slide } : {}) };
}

function rasterExtension(mime: string) {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return;
  }
}

async function preparePictures(
  opts: Pick<RecapOptions, "storage">,
  candidate: Candidate,
): Promise<
  | {
      readonly pictures: RecapPicture[];
      readonly visuals: object[];
      readonly attachments: { name: string; cid: string; mime: string }[];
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
  const attachments: { name: string; cid: string; mime: string }[] = [];
  let remaining = 48 * 1024 * 1024;
  const add = (pic: RecapPicture, info: object) => {
    if (pictures.length >= 240 || pictures.some((p) => p.cid === pic.cid && p.slide === pic.slide)) return;
    pictures.push(pic);
    const extension = rasterExtension(pic.mime);
    if (extension && pic.size <= remaining && attachments.length < 64) {
      const name = `visual-${pictures.length}.${extension}`;
      attachments.push({ name, cid: pic.cid, mime: pic.mime });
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
    if (
      format === "pdf" &&
      (bytes.byteLength < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46 || bytes[4] !== 0x2d)
    ) {
      return;
    }
    if (format === "pptx" && (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04)) {
      return;
    }
    const ext = format === "pdf" ? "pdf" : "pptx";
    const name = `deck.${ext}`;
    attachments.push({ name, cid: first.cid, mime: first.type });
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

export async function inspectRecapWait(
  opts: Pick<RecapOptions, "city" | "storage" | "now" | "is">,
  target: RecapWait,
  allowTranscriptOnly = false,
) {
  const list = await eventMaterials(opts, { event: target.event, privateDraft: true, allowTranscriptOnly });
  const matching = list.items.filter((row) => matchesRecap({ ...row, event: row.ref }, target));
  return !list.nextCursor && matching.length === 1 ? matching[0] : undefined;
}

export type EditorialScan = Pick<RecapOptions, "storage" | "city" | "now" | "since" | "is">;
type ScanOptions = EditorialScan &
  Pick<RecapOptions, "delay" | "manual" | "review" | "personalRule" | "cityEditorial"> &
  Partial<Pick<RecapOptions, "history">>;
interface Search {
  readonly slug?: string | undefined;
  readonly period?: string | undefined;
  readonly missingOnly?: boolean;
  readonly cursor?: string;
  readonly event?: string | undefined;
  readonly includeLinked?: boolean;
  readonly allowTranscriptOnly?: boolean;
  readonly privateDraft?: boolean;
}

function canDraft(article: Candidate["article"], privateDraft = false) {
  return article === "missing" || (privateDraft && article === "published");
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
  const events = calendarFromHeld(held, view, old)
    .filter(
      (e) =>
        e.standing === "on" &&
        !e.archived &&
        (!e.body.scope || e.body.scope === "public") &&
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
  const blocked = new Set(
    parseHeld(held, Hidden, city)
      .filter((h) => office.includes(h.by))
      .map((h) => here(h.key)),
  );
  for (const mark of parseHeld(held, Marks, city)) {
    if (
      mark.body.to !== "open" &&
      (here(mark.key).startsWith(`${resolveCityDid(view, mark.by)}~`) ||
        (mark.body.to !== "mine" && view.holders.coordinator.includes(mark.by)))
    )
      blocked.add(here(mark.key));
  }
  const takes = publicRecordings(held, view, old).filter(
    (t) =>
      !blocked.has(ref(t)) &&
      (!t.body.end || t.body.end <= now) &&
      (!opts.cityEditorial || (t.body.end !== undefined && t.body.end > t.body.start)),
  );
  const files = archiveFilesFromHeld(held, view, old).filter((f) => !f.body.private && !f.archived);
  const decks = archiveDecksFromHeld(held, view, old).filter((d) => !d.body.private && !d.archived);
  function byLink<T>(rows: readonly T[], link: (item: T) => string | undefined) {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
      const value = link(row);
      if (!value) continue;
      const key = here(value);
      const current = groups.get(key);
      if (current) current.push(row);
      else groups.set(key, [row]);
    }
    return groups;
  }
  const visibleItems = archiveFromHeld(held, view, old).filter((item) => !item.body.private && !item.archived && !blocked.has(ref(item)));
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
  const parsedArticles = parseHeld(held, DeckArticles, city).filter((item) => !item.archived && !blocked.has(ref(item)));
  const articles = byLink(parsedArticles, (item) => item.body.deck);
  const standaloneRecapsBySource = new Map<string, typeof parsedArticles>();
  const standaloneRecapsByEvent = new Map<string, typeof parsedArticles>();
  for (const art of parsedArticles) {
    if (art.body.deck?.trim() || articleWorkKind(art.body) !== "recap") continue;
    for (const src of art.body.from ?? []) {
      const key = here(src);
      const list = standaloneRecapsBySource.get(key);
      if (list) list.push(art);
      else standaloneRecapsBySource.set(key, [art]);
    }
    if (art.body.event) {
      const evKey = here(art.body.event);
      const list = standaloneRecapsByEvent.get(evKey);
      if (list) list.push(art);
      else standaloneRecapsByEvent.set(evKey, [art]);
    }
  }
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
    const seenArtCids = new Set<string>();
    const linked: typeof parsedArticles = [];
    const pushAll = (rows: typeof parsedArticles | undefined) => {
      for (const row of rows ?? []) {
        if (seenArtCids.has(row.cid)) continue;
        seenArtCids.add(row.cid);
        linked.push(row);
      }
    };
    const deckKey = deck ? ref(deck) : undefined;
    if (deckKey) {
      pushAll(articles.get(deckKey));
      pushAll(standaloneRecapsBySource.get(deckKey));
    }
    if (recordingRef) pushAll(standaloneRecapsBySource.get(recordingRef));
    if (originalRecordingRef) pushAll(standaloneRecapsBySource.get(originalRecordingRef));
    if (singleSessionEvent) {
      const byEv = standaloneRecapsByEvent.get(singleSessionEvent) ?? [];
      pushAll(
        byEv.filter((row) => {
          const from = (row.body.from ?? []).map(here);
          if (from.length === 0) return true;
          if (!recordingRef && !deckKey) return true;
          return (
            (recordingRef !== undefined && from.includes(recordingRef)) ||
            (originalRecordingRef !== undefined && from.includes(originalRecordingRef)) ||
            (deckKey !== undefined && from.includes(deckKey)) ||
            singleSessionEvent !== ""
          );
        }),
      );
    }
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
  const visibleFiles = files.filter((f) => !blocked.has(ref(f)));
  const eventFiles = byLink(visibleFiles, (x) => x.body.event);
  const latestConnect = new Map<string, { readonly chan: string; readonly to: string; readonly off: boolean }>();
  for (const conn of [...parseHeld(held, ArcConnects, city)].sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
    const chan = here(conn.body.chan);
    const to = here(conn.body.to);
    const k = `${chan}|${to}`;
    if (!latestConnect.has(k)) latestConnect.set(k, { chan, to, off: conn.body.off === true });
  }
  const visibleFileByRef = new Map(visibleFiles.map((f) => [ref(f), f]));
  const connectedEventFiles = new Map<string, typeof visibleFiles>();
  for (const conn of latestConnect.values()) {
    if (conn.off) continue;
    const fileItem = visibleFileByRef.get(conn.to);
    if (!fileItem) continue;
    const list = connectedEventFiles.get(conn.chan);
    if (list) list.push(fileItem);
    else connectedEventFiles.set(conn.chan, [fileItem]);
  }
  const eventSlides = byLink(decks, (x) => x.body.event);
  const recordingSlides = byLink(decks, (x) => (!x.body.event ? x.body.take : undefined));
  const eventRecordings = byLink(takes, (x) => x.body.event);
  const unbound = new Map(takes.filter((t) => !t.body.event).map((t) => [ref(t), t]));
  const candidates: Candidate[] = [];
  const history = typeof photosFor === "object" ? photosFor : undefined;
  for (const ev of events) {
    if ((filter.slug && selectedEvent !== ev) || !inPeriod(ev.body.start, now, filter.period, ev.body.tz)) continue;
    const event = here(ev.ref);
    if (filter.event && event !== filter.event) continue;
    const hosts = opts.cityEditorial ? (ev.hosts ?? [ev.host]) : [ev.host, ...(ev.hosts ?? [])];
    const speakers = new Set([...office, ...hosts].map((did) => resolveCityDid(view, did)));
    const trusted = (item: { by: string }) => speakers.has(resolveCityDid(view, item.by));
    const readable = (item: { by: string; key: string }) => !blocked.has(ref(item)) && (trusted(item) || opts.review === true);
    const seenMaterialRefs = new Set<string>();
    const rawMaterials: typeof visibleFiles = [];
    for (const f of [...(eventFiles.get(event) ?? []), ...(connectedEventFiles.get(event) ?? [])]) {
      const fRef = ref(f);
      if (seenMaterialRefs.has(fRef) || latestConnect.get(`${event}|${fRef}`)?.off) continue;
      seenMaterialRefs.add(fRef);
      if (readable(f)) rawMaterials.push(f);
    }
    const materials = rawMaterials;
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
      const speech = tx && readTranscript(tx)?.segs;
      const transcript = speech?.some((line) => line.text.trim()) ? take.body.text?.file : undefined;
      const gaps = durationMs ? checkRecapSpeech(speech ?? [], durationMs).gaps : [];
      const parts = allParts.filter((p) => gaps.some((g) => p.t0 < g.endMs && p.t0 + p.dur > g.startMs));
      const first = parts[0];
      if (!transcript && !first) continue;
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
      if (format === "pdf") {
        const pdfBytes = readStoredBlob(storage, f.body.file.cid);
        if (!isSlidePdf(f.body.file, f.body.title, pdfBytes, f.body.pages)) {
          documents++;
          continue;
        }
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
      .filter((f) => f.body.kind === "image" && isPhoto(f.body.file))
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
      const matches = recordings.filter((r) =>
        explicit
          ? r.ref === explicit
          : r.take?.body.turns?.some((t) => (t.deck ? here(t.deck) === deckRef : t.src && t.src === deck.body.files[0]?.cid)),
      );
      let recording =
        matches.length === 1 ? matches[0] : !explicit && recordings.length === 1 && eventDecks.length === 1 ? recordings[0] : undefined;
      const url = linksById.get(deckRef);
      const slideLessSession = Boolean(opts.review && !eventDecks.length && explicit === recording?.ref);
      if (!recording || (!deck.body.files.length && !url && !slideLessSession && deckRef !== recording.ref)) continue;
      if (opts.review && recording.incomplete && recording.breaks?.length && recording.transcript) {
        const original = recording;
        const raw = readStoredBlob(storage, recording.transcript);
        const segs = raw && readTranscript(raw)?.segs;
        if (segs) {
          const aligned = recordings.flatMap((other) => {
            if (
              other.incomplete ||
              !other.take ||
              !other.durationMs ||
              !other.transcript ||
              !other.recordingParts.length ||
              !other.recordingParts.every((p) => hasStoredBlob(storage, p.cid))
            )
              return [];
            const bytes = readStoredBlob(storage, other.transcript);
            const lines = bytes && readTranscript(bytes)?.segs;
            if (!lines) return [];
            const offsetMs = alignmentOffset(segs, lines, original.breaks ?? []);
            if (offsetMs === undefined || offsetMs < -1000 || other.durationMs + 1000 < (original.durationMs ?? 0) + offsetMs) return [];
            return [{ ...other, replacement: { original: original.ref, offsetMs } }];
          });
          if (aligned.length === 1 && aligned[0]) recording = aligned[0];
        }
      }
      const transcript = recording.transcript;
      if (!transcript && !recording.audio) continue;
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
        transcript && recording.recordingParts.length > (recording.parts?.length ?? 0)
          ? sha256Hex(JSON.stringify([recording.recordingParts, recording.durationMs]))
          : undefined;
      const sessionId = (selectedPhotos: typeof eligible, legacy = !!history && !history.recordingParts) =>
        sha256Hex(
          JSON.stringify([
            city,
            event,
            recording.ref,
            transcript ?? recording.parts ?? recording.audio?.cid,
            ...(transcript && recording.parts ? [recording.parts, recording.durationMs] : []),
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
      const draftable = canDraft(article, filter.privateDraft && !filter.missingOnly);
      const missingMedia =
        (opts.cityEditorial && recording.recordingParts.some((part) => !hasStoredBlob(storage, part.cid))) ||
        deck.body.files.some((f) => !hasStoredBlob(storage, f.cid, f.size)) ||
        (recording.parts
          ? recording.parts.some((p) => !hasStoredBlob(storage, p.cid))
          : !!recording.audio && !hasStoredBlob(storage, recording.audio.cid, recording.audio.size));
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
                  : recording.parts && transcript
                    ? "repair"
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
        (filter.privateDraft && (filter.slug || filter.event)))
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

const PAGE_SIZE = 12;
export async function eventMaterials(opts: Pick<RecapOptions, "city" | "storage" | "now" | "is">, filter: Search = {}) {
  const snapshot = await recapCandidates({ ...opts, since: 0, delay: 0, manual: true, review: true }, filter);
  const checks =
    filter.missingOnly && !(filter.includeLinked && filter.slug)
      ? (snapshot?.items.filter((row) => row.status === "check_access" && row.session && row.article === "missing") ?? [])
      : [];
  const all = (snapshot?.items ?? []).filter(
    (row) => !filter.missingOnly || row.ready || (filter.includeLinked && filter.slug && row.status === "check_access" && row.session),
  );
  const count = Math.max(all.length, checks.length);
  const version = sha256Hex(
    JSON.stringify([
      snapshot?.version,
      filter.slug,
      filter.period,
      filter.missingOnly,
      [...all, ...checks].map((r) => [r.ref, r.session, r.status]),
    ]),
  ).slice(0, 16);
  const offset = filter.cursor ? Number(filter.cursor.split(".")[1]) : 0;
  if (
    filter.cursor &&
    (!Number.isSafeInteger(offset) ||
      offset <= 0 ||
      offset >= count ||
      offset % PAGE_SIZE !== 0 ||
      filter.cursor !== `${version}.${offset}`)
  )
    throw new Error("The activity list changed. Start again.");
  const items = all.slice(offset, offset + PAGE_SIZE);
  const next = offset + PAGE_SIZE;
  return {
    items,
    total: all.length,
    missingOnly: filter.missingOnly === true,
    ...(checks.length ? { accessChecks: checks.slice(offset, next), accessCheckCount: checks.length } : {}),
    ...(next < count ? { nextCursor: `${version}.${next}` } : {}),
  };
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

export async function nextRecap(input: RecapOptions, previous?: RecapSource): Promise<RecapInput | undefined> {
  if (input.cityEditorial && (!input.event || !input.selection || (previous && input.event !== previous.event))) return;
  const opts = input.cityEditorial ? { ...input, review: true } : input;
  const { storage, city, manual } = opts;
  const automatic = opts.cityEditorial || opts.personalRule;
  const snapshot = await recapCandidates(
    opts,
    { event: previous?.event ?? opts.event },
    previous || opts.selection || opts.review ? "current" : "schedule",
  );
  if (!snapshot) return;
  const { version, candidates, held, office, here } = snapshot;
  let deckFailure: Error | undefined;
  for (const candidate of candidates) {
    const { id, recording, deckRef, event } = candidate;
    if (
      previous &&
      id !== previous.id &&
      (recording.ref !== previous.from[0] ||
        (deckRef !== previous.from[1] && (previous.presentation || previous.pictures.some((p) => p.slide))))
    )
      continue;
    if (opts.selection && id !== opts.selection) continue;
    if (candidate.url || !canDraft(candidate.article, opts.privateDraft && opts.manual && opts.review && !automatic)) continue;
    if (automatic && (candidate.reviewOnly || !recording.recordingParts.length)) continue;
    if (opts.personalRule && !manual && !candidate.deck.body.files.length) continue;
    const past = opts.history.filter((h) => h.id === id);
    if (past.length && (!manual || past.some((h) => h.state !== "failed" && h.state !== "stopped"))) continue;
    const take = recording.take;
    const transcript = recording.transcript;
    const bytes = readStoredBlob(storage, transcript);
    const decodedSegs = decodeStoredTranscriptSegs(bytes);
    const checked = decodedSegs && checkRecapSpeech(decodedSegs, recording.durationMs);
    const lines = checked?.usable;
    const unverifiedGaps =
      manual && opts.review && opts.articleOnly && !automatic && take && recording.audio && bytes && decodedSegs && checked
        ? draftOmissions(decodedSegs, checked, bytes)
        : undefined;
    const audio = unverifiedGaps ? undefined : recording.audio;
    if (!lines?.length && !recording.audio) continue;
    if (
      recording.parts
        ? recording.parts.some((part) => part.offset < 0 || !readStoredBlob(storage, part.cid))
        : recording.audio && !readStoredBlob(storage, recording.audio.cid)
    )
      continue;
    const media = await preparePictures(opts, candidate).catch((err: unknown) => {
      deckFailure = err instanceof Error ? err : new Error("Unable to prepare the event slides.");
      return undefined;
    });
    if (!media) continue;
    const flip = parseHeld(held, DeckFlips, city)
      .filter((f) => here(f.key) === deckRef && (office.includes(f.by) || f.by === candidate.deck.by))
      .sort((a, b) => b.at - a.at)[0];
    const presentation = candidate.deck.body.files[0]?.cid;
    const recorded = take?.body.turns?.find((t) => (t.deck ? here(t.deck) === deckRef : t.src && t.src === presentation));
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
      ...(recording.durationMs ? { durationMs: recording.durationMs } : {}),
      ...(opts.review ? { reviewOnly: true } : {}),
      ...(recording.replacement ? { replacement: recording.replacement } : {}),
      ...(opts.review && take?.body.translations?.length
        ? { translations: take.body.translations.map(({ lang, file }) => ({ lang, file })) }
        : {}),
      ...(audio ? { audio: audio.cid } : {}),
      ...(recording.recordingParts.length ? { recording: take ? `${take.by}~tape-${take.key}` : recording.ref } : {}),
      recordingParts: recording.recordingParts,
      ...(audio && recording.parts ? { parts: recording.parts } : {}),
    };
    const material = JSON.stringify(
      {
        event,
        recordingRef: recording.ref,
        eventTitle: candidate.eventTitle,
        agendaSpeakers: candidate.agendaSpeakers,
        eventStart: candidate.eventStart,
        eventEnd: candidate.eventEnd,
        archivePath: candidate.path,
        session: recording.title,
        slides: candidate.deck.body.title,
        ...(recording.replacement ? { replacement: recording.replacement } : {}),
        ...(media.deckPath ? { deckPath: media.deckPath, slideCount: media.slideCount } : {}),
        ...(recording.durationMs ? { recordingDurationMs: recording.durationMs } : {}),
        pictures: media.visuals,
        unverifiedGaps,
        transcript: lines && !audio ? buildTranscriptPromptLines(lines, timeline, speakers) : undefined,
        ...(audio && transcript ? { repair: true } : {}),
        audio: audio ? { cid: audio.cid, mime: audio.type } : undefined,
      },
      null,
      2,
    );
    return {
      source,
      published: candidate.article === "published",
      material,
      attachments: media.attachments,
      version,
      attempt: past.length + 1,
    };
  }
  if (deckFailure) throw deckFailure;
  return;
}

export async function stageEventMaterialsForChat(opts: {
  readonly storage: Storage;
  readonly city: string;
  readonly now: number;
  readonly slug: string;
  readonly is?: RecapOptions["is"];
}): Promise<
  | {
      readonly source: RecapSource;
      readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
      readonly summary: {
        readonly sessionPath: string;
        readonly deckPath?: string;
        readonly transcriptPath?: string;
        readonly photoCount: number;
        readonly slideCount: number;
        readonly hasAudioToTranscribe: boolean;
        readonly stagedFiles: readonly string[];
      };
    }
  | undefined
> {
  const { storage, city } = opts;
  const snapshot = await recapCandidates(
    { storage, city, now: opts.now, ...(opts.is ? { is: opts.is } : {}), since: 0, delay: 0, manual: true, review: true },
    { slug: opts.slug, allowTranscriptOnly: true },
    "current",
  );
  if (!snapshot) return;
  const { candidates, held, office, here } = snapshot;
  for (const candidate of candidates) {
    if (candidate.url) continue;
    const { id, recording, deckRef, event } = candidate;
    const take = recording.take;
    const transcript = recording.transcript;
    const bytes = readStoredBlob(storage, transcript);
    const decodedSegs = decodeStoredTranscriptSegs(bytes);
    const lines = decodedSegs && checkRecapSpeech(decodedSegs, recording.durationMs).usable;
    if (!lines?.length && !recording.audio) continue;
    const media = await preparePictures({ storage }, candidate).catch(() => undefined);
    if (!media) continue;
    const flip = parseHeld(held, DeckFlips, city)
      .filter((f) => here(f.key) === deckRef && (office.includes(f.by) || f.by === candidate.deck.by))
      .sort((a, b) => b.at - a.at)[0];
    const presentation = candidate.deck.body.files[0]?.cid;
    const recorded = take?.body.turns?.find((t) => (t.deck ? here(t.deck) === deckRef : t.src && t.src === presentation));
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
      ...(recording.durationMs ? { durationMs: recording.durationMs } : {}),
      reviewOnly: true,
      ...(recording.audio ? { audio: recording.audio.cid } : {}),
      ...(recording.recordingParts.length ? { recording: take ? `${take.by}~tape-${take.key}` : recording.ref } : {}),
      recordingParts: recording.recordingParts,
      ...(recording.parts ? { parts: recording.parts } : {}),
    };
    const transcriptLines = lines?.length && !recording.audio ? buildTranscriptPromptLines(lines, timeline, speakers) : undefined;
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
        event: candidate.event,
        eventTitle: candidate.eventTitle,
        agendaSpeakers: candidate.agendaSpeakers,
        eventStart: candidate.eventStart,
        eventEnd: candidate.eventEnd,
        archivePath: candidate.path,
        deckRef,
        recordingRef: recording.ref,
        ...(recording.replacement ? { originalRecordingRef: recording.replacement.original } : {}),
        session: recording.title,
        slides: candidate.deck.body.title,
        ...(media.deckPath ? { deckPath: media.deckPath, slideCount: media.slideCount } : { slideCount: media.slideCount }),
        ...(recording.durationMs ? { recordingDurationMs: recording.durationMs } : {}),
        ...(transcriptPath ? { transcriptPath } : {}),
        pictures: media.visuals,
        ...(recording.audio && transcript ? { repair: true } : {}),
        audio: recording.audio ? { cid: recording.audio.cid, mime: recording.audio.type } : undefined,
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
        hasAudioToTranscribe: Boolean(recording.audio),
        stagedFiles: files.map((f) => `/workspace/${f.path}`),
      },
    };
  }
  return;
}
