import {
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  calendarFromHeld,
  DeckArticles,
  DeckFlips,
  type DeckMaterial,
  type FileMaterial,
  Hidden,
  type Item,
  Marks,
  parseHeld,
  type RecapPicture,
  type RecapSource,
  readDeckArticle,
  readTranscript,
  resolveCityDid,
  resolveCityRef,
  type Take,
  Takes,
  v02FromHeld,
} from "@pol/app-kit";
import type { Storage } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";
import { type InspectDeckOptions, inspectDeckFile } from "./deck-audio.ts";
import { sha256Hex } from "./manuscript-compose.ts";
import { buildTranscriptPromptLines, readStoredBlob } from "./manuscript-writer.ts";
import { SessionTaintTracker } from "./taint.ts";
import { detectMediaMime } from "./tools.ts";

type FileEntry = FileMaterial["file"];
type Slides = Pick<DeckMaterial, "files" | "title" | "event" | "take">;
interface Recording {
  readonly ref: string;
  readonly at: number;
  readonly title: string;
  readonly take?: Take;
  readonly audio?: FileEntry;
  readonly parts?: RecapSource["parts"];
}
interface Candidate {
  readonly id: string;
  readonly event: string;
  readonly eventTitle: string;
  readonly recording: Recording;
  readonly deck: Item<Slides>;
  readonly deckRef: string;
  readonly photos: readonly Item<FileMaterial>[];
}
interface RecapInput {
  readonly source: RecapSource;
  readonly material: string;
  readonly attachments: readonly { name: string; cid: string; mime: string }[];
  readonly version: string;
  readonly attempt: number;
}
export interface RecapOptions {
  readonly storage: Storage;
  readonly city: string;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly now: number;
  readonly delay: number;
  readonly since: number;
  readonly manual: boolean;
  readonly history: readonly { id: string; state: string }[];
  readonly keepBlob?: InspectDeckOptions["keepBlob"];
}

const watchedTypes = [
  "ev/event",
  "ev/edit",
  "ev/review",
  "ev/trash",
  "ev/hosts",
  "arc/deck",
  "arc/file",
  "arc/flip",
  "arc/article",
  "arc/mark",
  "arc/hide",
  "tape/take",
  "v02/link",
  "city/role",
  "city/card",
];
export function recapVersion(storage: Storage, city: string): string {
  return watchedTypes.map((type) => storage.catalog.version(city, type)).join(",");
}
const isSlides = (file: FileEntry) =>
  file.type === "application/pdf" ||
  file.type === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
  /\.(pptx|pdf)$/i.test(file.name ?? "");
const isPhoto = (file: FileEntry) => /^image\/(jpeg|png|webp|gif)$/.test(file.type);
function photo(storage: Storage, file: FileEntry, ref: string, slide?: number): RecapPicture | undefined {
  const bytes = readStoredBlob(storage, file.cid);
  if (!bytes || !isPhoto(file) || detectMediaMime(bytes) !== file.type) return;
  return { cid: file.cid, mime: file.type, size: bytes.byteLength, ref, ...(slide !== undefined ? { slide } : {}) };
}

async function preparePictures(opts: RecapOptions, candidate: Candidate) {
  const { deck, deckRef, photos } = candidate;
  const pictures: RecapPicture[] = [];
  const visuals: object[] = [];
  const attachments: { name: string; cid: string; mime: string }[] = [];
  let remaining = 12 * 1024 * 1024;
  const add = (pic: RecapPicture, info: object) => {
    if (pictures.length >= 200 || pictures.some((p) => p.cid === pic.cid)) return;
    pictures.push(pic);
    const extension = pic.mime === "image/jpeg" ? "jpg" : pic.mime === "image/png" ? "png" : pic.mime === "image/webp" ? "webp" : undefined;
    if (extension && pic.size <= remaining && attachments.length < 12) {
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
  const first = deck.body.files[0];
  if (!first) return;
  if (isSlides(first)) {
    const bytes = readStoredBlob(opts.storage, first.cid);
    if (!bytes || !opts.keepBlob) return;
    const result = await inspectDeckFile({
      bytes,
      mime: first.type,
      fileName: first.name ?? (first.type === "application/pdf" ? "slides.pdf" : "slides.pptx"),
      title: deck.body.title,
      keepBlob: opts.keepBlob,
    });
    for (const p of result.slides) {
      add(
        { cid: p.slideCid, mime: p.slideMime, size: p.slideSize, slide: p.slide, ref: deckRef },
        { slide: p.slide, title: p.title, text: p.text, notes: p.notes },
      );
    }
  } else {
    let slide = 0;
    for (const file of deck.body.files) {
      const pic = photo(opts.storage, file, deckRef, ++slide);
      if (!pic) return;
      add(pic, { slide, name: file.name });
    }
  }
  return pictures.length ? { pictures, visuals, attachments } : undefined;
}

async function recapCandidates(opts: Pick<RecapOptions, "storage" | "city" | "now" | "delay" | "manual" | "since" | "is">) {
  const { storage, city, now, delay, manual, since } = opts;
  const version = recapVersion(storage, city);
  const { reader, queryMany } = createStorageCityReader(storage, city, "event-recap", new SessionTaintTracker(), now);
  const { view } = await loadFoldedCityView(storage, reader, city, city, city, opts.is);
  if (view.closed) return;
  const held = await queryMany([
    { to: city, type: "ev/*" },
    { to: city, type: "arc/*" },
    { to: city, type: "tape/take" },
    { to: city, by: city, type: "v02/link" },
  ]);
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
        e.body.end + delay * 60_000 <= now,
    )
    .sort((a, b) => b.body.end - a.body.end || a.ref.localeCompare(b.ref));
  if (!events.length) return;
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
  const takes = old
    .with(Takes, parseHeld(held, Takes, city))
    .filter((t) => !t.archived && !blocked.has(ref(t)) && (!t.body.end || t.body.end <= now));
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
  const eventFiles = byLink(files, (x) => x.body.event);
  const eventSlides = byLink(decks, (x) => x.body.event);
  const recordingSlides = byLink(decks, (x) => (!x.body.event ? x.body.take : undefined));
  const eventRecordings = byLink(takes, (x) => x.body.event);
  const unbound = new Map(takes.filter((t) => !t.body.event).map((t) => [ref(t), t]));
  const candidates: Candidate[] = [];
  for (const ev of events) {
    const event = here(ev.ref);
    const speakers = new Set([...office, ev.host, ...(ev.hosts ?? [])].map((did) => resolveCityDid(view, did)));
    const trusted = (item: { by: string }) => speakers.has(resolveCityDid(view, item.by));
    const materials = (eventFiles.get(event) ?? []).filter(trusted);
    const eventDecks: Item<Slides>[] = (eventSlides.get(event) ?? []).filter(trusted);
    const selected = new Map((eventRecordings.get(event) ?? []).filter(trusted).map((t) => [ref(t), t]));
    for (const d of eventDecks) {
      const take = d.body.take && unbound.get(here(d.body.take));
      if (take && trusted(take) && (take.by === d.by || office.includes(d.by))) selected.set(ref(take), take);
    }
    const recordings: Recording[] = [];
    for (const [key, take] of selected) {
      const parts = take.body.text?.file || !take.body.end ? [] : [...(take.body.parts ?? [])].sort((a, b) => a.t0 - b.t0 || a.n - b.n);
      const first = parts[0];
      if (!take.body.text?.file && !first) continue;
      recordings.push({
        ref: key,
        at: take.at,
        title: take.body.title,
        take,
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
        if (f.body.kind === "audio") recordings.push({ ref: ref(f), at: f.at, title: f.body.title, audio: f.body.file });
    }
    if (!recordings.length) continue;
    for (const r of recordings) eventDecks.push(...(recordingSlides.get(r.ref) ?? []).filter(trusted));
    for (const f of materials)
      if (isSlides(f.body.file) && !eventDecks.some((d) => d.body.files.some((p) => p.cid === f.body.file.cid))) {
        eventDecks.push({ ...f, body: { title: f.body.title, files: [f.body.file], event } });
      }
    const photos = materials
      .filter((f) => f.body.kind === "image" && isPhoto(f.body.file))
      .sort((a, b) => a.at - b.at || a.cid.localeCompare(b.cid));
    for (const deck of eventDecks) {
      const deckRef = ref(deck);
      const explicit = deck.body.take ? here(deck.body.take) : undefined;
      const matches = recordings.filter((r) =>
        explicit
          ? r.ref === explicit
          : r.take?.body.turns?.some((t) => (t.deck ? here(t.deck) === deckRef : t.src && t.src === deck.body.files[0]?.cid)),
      );
      const recording =
        matches.length === 1 ? matches[0] : !explicit && recordings.length === 1 && eventDecks.length === 1 ? recordings[0] : undefined;
      if (!recording || !deck.body.files.length) continue;
      const transcript = recording.take?.body.text?.file;
      if (!transcript && !recording.audio) continue;
      const attached = photos
        .filter(
          (p) =>
            ((recordings.length === 1 && eventDecks.length === 1) ||
              p.body.from?.some((r) => here(r) === recording.ref || here(r) === deckRef)) &&
            !deck.body.files.some((f) => f.cid === p.body.file.cid),
        )
        .slice(0, 12);
      if (!manual && Math.max(ev.body.end + delay * 60_000, recording.at, deck.at, ...attached.map((f) => f.at)) < since) continue;
      const id = sha256Hex(
        JSON.stringify([
          city,
          event,
          recording.ref,
          transcript ?? recording.parts ?? recording.audio?.cid,
          deckRef,
          deck.body.files.map((f) => f.cid),
          attached.map((f) => f.body.file.cid),
        ]),
      ).slice(0, 32);
      candidates.push({ id, event, eventTitle: ev.body.title, recording, deck, deckRef, photos: attached });
    }
    if (manual && candidates.length) break;
  }
  return { version, candidates, held, office, here, ref };
}

export async function recapStillPublic(opts: Pick<RecapOptions, "storage" | "city" | "now" | "is">, source: RecapSource): Promise<boolean> {
  const snapshot = await recapCandidates({ ...opts, delay: 0, since: 0, manual: false });
  return (
    !!snapshot &&
    snapshot.version === recapVersion(opts.storage, opts.city) &&
    snapshot.candidates.some((item) => item.event === source.event && item.id === source.id)
  );
}

export async function nextRecap(opts: RecapOptions): Promise<RecapInput | undefined> {
  const { storage, city, manual } = opts;
  const snapshot = await recapCandidates(opts);
  if (!snapshot) return;
  const { version, candidates, held, office, here, ref } = snapshot;
  let deckFailure: Error | undefined;
  for (const candidate of candidates) {
    const { id, recording, deckRef, event } = candidate;
    const past = opts.history.filter((h) => h.id === id);
    if (past.length && (!manual || past.some((h) => h.state !== "failed" && h.state !== "stopped"))) continue;
    const take = recording.take;
    const transcript = take?.body.text?.file;
    const bytes = readStoredBlob(storage, transcript);
    const talk = bytes && readTranscript(bytes);
    if (!talk?.segs.length && !recording.audio) continue;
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
    const turns = flip?.body.flips ?? take?.body.turns?.find((t) => t.deck && here(t.deck) === deckRef)?.flips;
    const speakers = new Map(take?.body.speakers?.map((s) => [s.sp, s.name]));
    const article = parseHeld(held, DeckArticles, city)
      .filter((a) => a.by === city && here(a.body.deck) === deckRef && !a.body.lang.trim())
      .sort((a, b) => b.at - a.at)[0];
    const articleBytes = readStoredBlob(storage, article?.body.file);
    const edition = articleBytes && readDeckArticle(articleBytes);
    const source: RecapSource = {
      id,
      event,
      from: [...new Set([recording.ref, deckRef, ...media.pictures.map((p) => p.ref), ...(article && edition ? [ref(article)] : [])])],
      pictures: media.pictures,
      ...(transcript ? { transcript } : {}),
      ...(recording.audio ? { audio: recording.audio.cid } : {}),
      ...(recording.parts ? { parts: recording.parts } : {}),
    };
    const material = JSON.stringify(
      {
        eventTitle: candidate.eventTitle,
        session: recording.title,
        slides: candidate.deck.body.title,
        pictures: media.visuals,
        transcript: talk ? buildTranscriptPromptLines(talk.segs, turns, speakers) : undefined,
        audio: recording.audio ? { cid: recording.audio.cid, mime: recording.audio.type } : undefined,
        previousEdit: edition?.sections,
      },
      null,
      2,
    );
    return { source, material, attachments: media.attachments, version, attempt: past.length + 1 };
  }
  if (deckFailure) throw deckFailure;
  return;
}
