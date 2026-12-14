import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  archiveCreditsOf,
  archiveDecksFromHeld,
  archiveFromHeld,
  archivePublicAccess,
  calendarFromHeld,
  cleanManuscript,
  DeckArticles,
  type DeckFlipPoint,
  DeckFlips,
  fromUtf8,
  isManuscript,
  type Manuscript,
  type ManuscriptBounds,
  Materials,
  parseHeld,
  presentationFile,
  readTranscript,
  resolveCityRef,
  Takes,
  type TranscriptSeg,
  transcriptGaps,
  translationLang,
  utf8,
  v02FromHeld,
} from "@pol/app-kit";
import { type CityView, resolveCityDid } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { Storage } from "@pol/host";
import { SvcFailure, type Who } from "@pol/svc-kit";
import { type BlobRef, Cid, DRISL, toHex } from "@pol/zu";
import type { CityRecordSigner } from "./city-pass.ts";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";
import { inspectDeckFile } from "./deck-audio.ts";
import { composeManuscript, formatClock, type ManuscriptModel, sha256Hex } from "./manuscript-compose.ts";
import type { ManuscriptClaim } from "./manuscript-store.ts";
import type { AgentStore } from "./store.ts";
import { SessionTaintTracker } from "./taint.ts";
import type { KeptBlobRef } from "./tools.ts";

export type { ManuscriptModelMessage } from "./manuscript-compose.ts";

const MANUSCRIPT_SWEEP_INTERVAL_MS = 60_000;
const MANUSCRIPT_INITIAL_DELAY_MS = 180_000;
const MANUSCRIPT_EVENT_DEBOUNCE_MS = 5_000;
const MANUSCRIPT_CHUNK_CHARS = 12_000;
const WATCHED_RECORD_TYPES: ReadonlySet<string> = new Set([
  "arc/item",
  "arc/deck",
  "arc/flip",
  "arc/mark",
  "arc/hide",
  "arc/connect",
  "ev/event",
  "ev/edit",
  "ev/hosts",
  "ev/review",
  "ev/trash",
  "ev/places",
  "sola/auto",
  "sola/account",
  "tape/take",
  "v02/link",
  "city/role",
  "city/card",
]);
class ManuscriptStopped extends Error {}

interface ManuscriptWriterOptions {
  readonly city: string;
  readonly store: AgentStore;
  readonly storage?: Storage;
  readonly citySigner?: CityRecordSigner;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly hasModelBackend: () => boolean;
  readonly callModel: ManuscriptModel;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly now?: () => number;
  readonly initialDelayMs?: number;
  readonly sweepIntervalMs?: number;
  readonly debounceMs?: number;
  readonly chunkChars?: number;
  readonly log?: {
    info(msg: string, ...args: unknown[]): void;
    warn(msg: string, ...args: unknown[]): void;
  };
}

function detectPrimaryLanguage(segs: readonly TranscriptSeg[]): "zh-Hans" | "en" {
  let cjk = 0;
  let latin = 0;
  for (const seg of segs) {
    for (const ch of seg.text) {
      const code = ch.codePointAt(0) ?? 0;
      if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
        cjk += 1;
      } else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
        latin += 1;
      }
    }
  }
  if (cjk === 0) return "en";
  return cjk / (cjk + latin) >= 0.12 ? "zh-Hans" : "en";
}

function slideAtTime(flips: readonly DeckFlipPoint[] | undefined, tMs: number): number {
  if (!flips || flips.length === 0) return 0;
  let current = flips[0]?.page ?? 0;
  for (const flip of flips) {
    if (flip.t <= tMs) current = flip.page;
    else break;
  }
  return current;
}

export function buildTranscriptPromptLines(
  segs: readonly TranscriptSeg[],
  flips: readonly DeckFlipPoint[] | undefined,
  speakers: ReadonlyMap<string, string>,
): string[] {
  const lines: string[] = [];
  for (const seg of segs) {
    const clean = seg.text.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const page = slideAtTime(flips, seg.t);
    const speakerLabel = seg.sp !== "" ? (speakers.get(seg.sp) ?? seg.sp) : "";
    const sp = speakerLabel !== "" ? `[${speakerLabel}]` : "";
    const slideTag = page > 0 ? `(#${page})` : "";
    const line = `[${formatClock(seg.t)}]${slideTag}${sp} ${clean}`;
    lines.push(line);
  }
  return lines;
}

function articleKey(deck: string, lang: string): string {
  return `${sha256Hex(deck).slice(0, 32)}-${lang || "orig"}`;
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

export class ManuscriptWriterScheduler {
  private readonly city: string;
  private readonly storage: Storage | undefined;
  private readonly citySigner: CityRecordSigner | undefined;
  private readonly keepBlob: ((bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef) | undefined;
  private readonly hasModelBackend: () => boolean;
  private readonly callModel: ManuscriptModel;
  private readonly is: ((asker: string | undefined, who: Who) => boolean) | undefined;
  private readonly now: () => number;
  private readonly initialDelayMs: number;
  private readonly sweepIntervalMs: number;
  private readonly debounceMs: number;
  private readonly chunkChars: number;
  private readonly log: ManuscriptWriterOptions["log"];

  private disposed = false;
  private activeRun: Promise<number> | undefined;
  private pendingRescan = false;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly store: AgentStore;
  private claim: ManuscriptClaim | undefined;

  constructor(opts: ManuscriptWriterOptions) {
    this.city = opts.city;
    this.store = opts.store;
    this.storage = opts.storage;
    this.citySigner = opts.citySigner;
    this.keepBlob = opts.keepBlob;
    this.hasModelBackend = opts.hasModelBackend;
    this.callModel = opts.callModel;
    this.is = opts.is;
    this.now = opts.now ?? Date.now;
    this.initialDelayMs = opts.initialDelayMs ?? MANUSCRIPT_INITIAL_DELAY_MS;
    this.sweepIntervalMs = opts.sweepIntervalMs ?? MANUSCRIPT_SWEEP_INTERVAL_MS;
    this.debounceMs = opts.debounceMs ?? MANUSCRIPT_EVENT_DEBOUNCE_MS;
    this.chunkChars = opts.chunkChars ?? MANUSCRIPT_CHUNK_CHARS;
    this.log = opts.log;
  }

  startTimer(): void {
    if (this.disposed || this.sweepTimer !== undefined || this.initialTimer !== undefined) return;
    this.initialTimer = setTimeout(() => {
      this.initialTimer = undefined;
      if (this.disposed) return;
      void this.trigger();
      this.sweepTimer = setInterval(() => {
        if (!this.disposed) void this.trigger();
      }, this.sweepIntervalMs);
      this.sweepTimer.unref?.();
    }, this.initialDelayMs);
    this.initialTimer.unref?.();
  }

  notify(recordType: string): void {
    if (this.disposed || !WATCHED_RECORD_TYPES.has(recordType)) return;
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      if (this.activeRun) this.pendingRescan = true;
      else if (!this.disposed) void this.trigger();
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    this.claim?.release("stopped");
    this.claim = undefined;
    if (this.initialTimer !== undefined) {
      clearTimeout(this.initialTimer);
      this.initialTimer = undefined;
    }
    if (this.sweepTimer !== undefined) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
  }

  trigger(): Promise<number> {
    if (this.disposed) return Promise.resolve(0);
    if (this.activeRun) return this.activeRun;
    const run = this.drainLoop().finally(() => {
      this.activeRun = undefined;
    });
    this.activeRun = run;
    return run;
  }

  runOnce(): Promise<number> {
    return this.trigger();
  }

  drain(): Promise<void> {
    return (this.activeRun ?? Promise.resolve(0)).then(
      () => undefined,
      () => undefined,
    );
  }

  private async drainLoop(): Promise<number> {
    let writtenDecks = 0;
    do {
      this.pendingRescan = false;
      writtenDecks += await this.sweepOnce();
    } while (this.pendingRescan && !this.disposed);
    return writtenDecks;
  }

  private sourceVersion(storage: Storage): string {
    return [...WATCHED_RECORD_TYPES].map((type) => storage.catalog.version(this.city, type)).join(",");
  }

  private async sweepOnce(): Promise<number> {
    const storage = this.storage;
    const citySigner = this.citySigner;
    const keepBlob = this.keepBlob;
    if (this.disposed || !storage || !citySigner || !keepBlob || !this.hasModelBackend()) return 0;
    const sourceVersion = this.sourceVersion(storage);
    let articleVersion = storage.catalog.version(this.city, "arc/article");
    const { reader, queryMany } = createStorageCityReader(
      storage,
      this.city,
      "city-manuscript-writer",
      new SessionTaintTracker(),
      this.now(),
    );
    const { view } = await loadFoldedCityView(storage, reader, this.city, this.city, this.city, this.is);
    if (this.disposed || view.closed) return 0;
    const held = await queryMany([
      { to: this.city, type: "arc/*" },
      { to: this.city, type: "ev/*" },
      { to: this.city, type: "sola/auto" },
      { to: this.city, type: "sola/account" },
      { to: this.city, type: "tape/take" },
      { to: this.city, by: this.city, type: "v02/link" },
    ]);
    const v02 = v02FromHeld(held, this.city);
    const visibleDecks = archiveDecksFromHeld(held, view, v02).filter((d) => d.body.private !== true);
    if (!visibleDecks.length) return 0;
    const byChrono = <T extends { readonly at: number; readonly cid: string }>(a: T, b: T): number =>
      a.at - b.at || compareCid(a.cid, b.cid);
    const chronoFlips = [...parseHeld(held, DeckFlips, this.city)].sort(byChrono);
    const articles = [...parseHeld(held, DeckArticles, this.city)]
      .filter((a) => a.by === this.city || (a.body.lang.trim() !== "" && view.residents.includes(resolveCityDid(view, a.by))))
      .sort(byChrono);
    const published = new Map<string, Map<string, (typeof articles)[number]>>();
    for (const article of articles) {
      const key = v02.here(article.body.deck);
      const byLang = published.get(key) ?? new Map<string, (typeof articles)[number]>();
      byLang.set(translationLang(article.body.lang.trim()), article);
      published.set(key, byLang);
    }
    const takes = publicRecordings(held, view, v02);
    const takesByRef = new Map<string, (typeof takes)[number]>();
    for (const tk of takes) {
      const ref = `${tk.by}~${tk.key}`;
      const owner = resolveCityDid(view, tk.by);
      takesByRef.set(ref, tk);
      takesByRef.set(`${owner}~${tk.key}`, tk);
    }
    let processed = 0;
    for (const deck of visibleDecks) {
      if (
        this.disposed ||
        !this.hasModelBackend() ||
        this.sourceVersion(storage) !== sourceVersion ||
        articleVersion !== storage.catalog.version(this.city, "arc/article")
      )
        break;
      const deckRef = `${deck.by}~${deck.key}`;
      const resolvedRef = `${resolveCityDid(view, deck.by)}~${deck.key}`;
      const takeRef = deck.body.take ? v02.here(deck.body.take) : undefined;
      const matchedTake = takeRef ? takesByRef.get(takeRef) : undefined;
      const transcriptFileCid = matchedTake?.body.text?.file;
      if (!matchedTake || !transcriptFileCid) continue;
      const existing = new Map([...(published.get(deckRef) ?? []), ...(published.get(resolvedRef) ?? [])]);
      const transcriptBytes = readStoredBlob(storage, transcriptFileCid);
      if (!transcriptBytes) continue;
      const transcript = readTranscript(transcriptBytes);
      if (!transcript?.segs.length) continue;
      const duration = matchedTake.body.parts?.reduce((end, part) => Math.max(end, part.t0 + part.dur), 0);
      if (duration && transcriptGaps(transcript.segs, duration).some((gap) => gap.endMs === duration)) continue;
      const primaryLang = existing.has("en") ? "en" : existing.has("zh-Hans") ? "zh-Hans" : detectPrimaryLanguage(transcript.segs);
      const secondaryLang = primaryLang === "zh-Hans" ? "en" : "zh-Hans";
      const required = [primaryLang, secondaryLang];
      if (existing.has("") || required.every((lang) => existing.has(lang))) continue;
      if (
        required.some((lang) => !existing.has(lang) && storage.existing(this.city)?.atPath("arc/article", articleKey(deckRef, lang)).length)
      )
        continue;
      let flips: readonly DeckFlipPoint[] | undefined;
      let flipEnd: number | undefined;
      const firstFile = deck.body.files[0];
      if (!firstFile || (deck.body.files.every((file) => file.type.startsWith("image/")) && deck.body.files.length < deck.body.pages))
        continue;
      if (matchedTake.body.turns && matchedTake.body.turns.length > 0) {
        const turn =
          matchedTake.body.turns.find(
            (tr) => tr.deck !== undefined && (v02.here(tr.deck) === deckRef || v02.here(tr.deck) === resolvedRef),
          ) ??
          (firstFile?.cid ? matchedTake.body.turns.find((tr) => tr.src === firstFile.cid) : undefined) ??
          (matchedTake.body.turns.length === 1 ? matchedTake.body.turns[0] : undefined);
        if (turn && turn.flips.length > 0) {
          flips = turn.flips;
          flipEnd = turn.end;
        }
      }
      for (const fl of chronoFlips) {
        const flKey = v02.here(fl.key);
        if (flKey === deckRef || flKey === resolvedRef || fl.key === deckRef) {
          flips = fl.body.flips;
          flipEnd = fl.body.end;
        }
      }

      const maxSegEnd = transcript.segs.reduce((m, s) => Math.max(m, s.t + s.d), 0);
      const partsEnd = (matchedTake.body.parts ?? []).reduce((m, p) => Math.max(m, p.t0 + p.dur), 0);
      const spanDur =
        matchedTake.body.end !== undefined && matchedTake.body.end > matchedTake.body.start
          ? matchedTake.body.end - matchedTake.body.start
          : 0;
      const durMs = Math.max(60_000, flipEnd ?? 0, partsEnd, spanDur, maxSegEnd + 15_000);
      const pages = Math.max(1, deck.body.pages);
      const bounds: ManuscriptBounds = { pages, durMs };
      const speakers = new Map((matchedTake.body.speakers ?? []).map((s) => [s.sp, s.name]));

      const recipe = sha256Hex(JSON.stringify(["manuscript-v2", deck.body.files, bounds, this.chunkChars, primaryLang, secondaryLang]));
      const source = sha256Hex(JSON.stringify([recipe, deck.cid, matchedTake.cid, transcriptFileCid, flips]));
      const claim = this.store.manuscripts.claim({ city: this.city, deck: deckRef, source, now: this.now });
      if (!claim) continue;
      this.claim = claim;
      let outcome: "failed" | "stopped" | "done" = "stopped";
      const ensureActive = () => {
        if (
          this.disposed ||
          !this.hasModelBackend() ||
          this.sourceVersion(storage) !== sourceVersion ||
          articleVersion !== storage.catalog.version(this.city, "arc/article") ||
          !claim.renew()
        )
          throw new ManuscriptStopped();
      };
      try {
        const existingByLang = new Map<string, Manuscript>();
        for (const lang of required) {
          const article = existing.get(lang);
          if (!claim.reconcile(lang, article?.body.file, article?.cid)) throw new ManuscriptStopped();
          if (!article) continue;
          const bytes = readStoredBlob(storage, article.body.file);
          const text = bytes ? fromUtf8(bytes) : undefined;
          const parsed = text ? cleanManuscript(JSON.parse(text), pages) : undefined;
          if (!parsed || !isManuscript(parsed)) throw new ManuscriptStopped();
          existingByLang.set(lang, parsed);
        }
        const haveSlides = () =>
          deck.body.files.every((file) => file.size > 0 && readStoredBlob(storage, file.cid)?.byteLength === file.size);
        if (!haveSlides()) continue;
        const slideOutline = await this.extractSlideOutline(storage, deck.body.title, firstFile);
        const header = [
          `Deck title: ${deck.body.title}`,
          ...(deck.body.sharer?.who ? [`Speaker / sharer: ${deck.body.sharer.who}`] : []),
          ...(deck.body.about ? [`Talk description: ${deck.body.about}`] : []),
          `Slide count: ${pages} · Duration: ${formatClock(durMs)}`,
        ].join("\n");
        const generated = await composeManuscript({
          claim,
          ensureActive,
          callModel: this.callModel,
          task: source,
          recipe,
          header,
          slideOutline,
          transcript: buildTranscriptPromptLines(transcript.segs, flips, speakers).join("\n"),
          chunkChars: this.chunkChars,
          bounds,
          primaryLang,
          secondaryLang,
          existing: existingByLang,
        });
        ensureActive();
        if (!haveSlides() || !readStoredBlob(storage, transcriptFileCid)) continue;
        for (const [lang, manuscript] of generated) {
          if (existing.has(lang)) continue;
          ensureActive();
          const bytes = utf8(JSON.stringify({ lang, ...manuscript }));
          const kept = await keepBlob(bytes, "application/json");
          ensureActive();
          const ref = Cid.parse(kept.cid);
          if (!ref.matches(bytes) || kept.size !== bytes.byteLength || !readStoredBlob(storage, kept.cid))
            throw new Error("Missing manuscript blob");
          const blob: BlobRef = { $type: "blob", ref, mime: "application/json", size: kept.size };
          const key = articleKey(deckRef, lang);
          if (storage.existing(this.city)?.atPath("arc/article", key).length) throw new ManuscriptStopped();
          claim.beginWrite(lang, kept.cid);
          const credits = archiveCreditsOf(existing.get(primaryLang)?.body);
          const receipt = await citySigner.putRecord("arc/article", key, {
            deck: deckRef,
            lang,
            ...(credits.creator ? { creator: [...credits.creator] } : {}),
            ...(credits.creditText ? { creditText: credits.creditText } : {}),
            file: kept.cid,
            size: kept.size,
            blob,
          });
          if (this.disposed || !claim.renew()) throw new ManuscriptStopped();
          if (receipt.stat !== "ok") {
            claim.rejectWrite(lang);
            throw new Error(`City rejected article (${receipt.stat})`);
          }
          if (!receipt.cid || !claim.reconcile(lang, kept.cid, receipt.cid.toString())) throw new ManuscriptStopped();
          if (!storage.existing(this.city)?.current("arc/article", key)?.cid.equals(receipt.cid)) throw new ManuscriptStopped();
          articleVersion = storage.catalog.version(this.city, "arc/article");
          ensureActive();
        }
        this.log?.info("published city-signed manuscript for %s (%s + %s)", deckRef, primaryLang, secondaryLang);
        processed++;
        outcome = "done";
      } catch (err) {
        if (err instanceof SvcFailure && err.word === "full") return processed;
        if (!this.disposed && !(err instanceof ManuscriptStopped)) {
          outcome = "failed";
          this.log?.warn("manuscript generation failed for %s: %s", deckRef, err instanceof Error ? err.message : String(err));
        }
      } finally {
        claim.release(outcome);
        this.claim = undefined;
      }
    }
    return processed;
  }

  private async extractSlideOutline(
    storage: Storage,
    title: string,
    firstFile: { readonly cid: string; readonly type: string; readonly name?: string },
  ): Promise<string> {
    if (!presentationFile(firstFile)) {
      return "(Slide deck stored as raster images; align chapters using the (#page) markers in the transcript.)";
    }
    const bytes = readStoredBlob(storage, firstFile.cid);
    if (!bytes) throw new ManuscriptStopped();
    try {
      const inspected = await inspectDeckFile({
        bytes,
        ...(firstFile.name ? { fileName: firstFile.name } : {}),
        mime: firstFile.type,
        title,
        keepBlob: (b) => ({ cid: "bafkreislideoutline", size: b.byteLength }),
      });
      const charsPerSlide = Math.min(420, Math.floor(58_800 / Math.max(1, inspected.slides.length)));
      return inspected.slides
        .map((s) => {
          const body = [s.title, ...s.bullets, s.text, s.notes ?? ""]
            .map((x) => x.replace(/\s+/g, " ").trim())
            .filter((x) => x !== "")
            .join(" | ");
          const excerpt = body.length > charsPerSlide ? `${body.slice(0, charsPerSlide)}…` : body;
          return `Slide #${s.slide}: ${excerpt || "(visual slide)"}`;
        })
        .join("\n");
    } catch {
      return "(Could not parse slide text; align chapters using the (#page) markers in the transcript.)";
    }
  }
}
