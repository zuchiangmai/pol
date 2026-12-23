import { fillTranscriptGaps, segsOfTokens, type TranscriptSeg, transcriptGaps, translationLang } from "@pol/app-kit/kinds";
import { readLive } from "@pol/boot/config";
import { recordSlug, resolveRecordSlug } from "@pol/contract/routes";
import { Cid } from "@pol/zu";
import {
  normalizeSttHintLangs,
  orderedEditionLangs,
  orderedTakeParts,
  sha256Hex,
  takeDurationMs,
  takeGapCheckHash,
  writeGapPatch,
} from "./archive-editions.ts";
import { cityArchiveWork, type VenueWork, venueAttempt } from "./billing.ts";
import { normalizeCaptionSegs, readCaptionSource } from "./captions.ts";
import type { VenueEngine, VenueEngineOptions } from "./pipeline.ts";
import type { CaptionSource } from "./translations.ts";

export interface TranscriptionItem {
  href: string;
  title: string;
  version: string;
  lang: string;
  complete: boolean;
}

export type TranscriptionDecision =
  | { kind: "blocked"; spentMicros?: number }
  | { kind: "progress"; summary?: string; spentMicros?: number }
  | { kind: "done"; spentMicros?: number };

type Offer = (item: TranscriptionItem) => boolean;

export interface ReplayTranscriptions {
  enable(): void;
  refresh(): void;
  current(item: TranscriptionItem): boolean;
  manage(fn: Offer): () => void;
  request(href: string, lang?: string): Promise<TranscriptionItem | undefined>;
  step(item: TranscriptionItem, answers: readonly string[], allowed: () => boolean, budgetMicros?: number): Promise<TranscriptionDecision>;
}

function sourceVersion(row: CaptionSource): string {
  const parts = orderedTakeParts(row.take);
  return sha256Hex(JSON.stringify([row.take.ref, row.take.cid, row.take.body.text?.file, parts.map((p) => [p.n, p.t0, p.dur, p.file])]));
}

function descriptor(row: CaptionSource, lang: string, complete: boolean): TranscriptionItem {
  return {
    href: `/archive/b/${recordSlug(row.aliases[0] ?? "", row.title)}`,
    title: row.title,
    version: sourceVersion(row),
    lang,
    complete,
  };
}

function parseLanguageHint(target?: string): string | undefined {
  const clean = (target ?? "").trim();
  if (!clean || clean.toLowerCase() === "auto") return "auto";
  if (clean.length > 40 || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/i.test(clean)) return undefined;
  return translationLang(clean);
}

function parseCachedPartSegs(raw: string): TranscriptSeg[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(parsed)) return;
  const out: TranscriptSeg[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") return;
    const rec = item as Record<string, unknown>;
    if (typeof rec.t !== "number" || typeof rec.d !== "number" || typeof rec.sp !== "string" || typeof rec.text !== "string") return;
    out.push({ t: rec.t, d: rec.d, sp: rec.sp, text: rec.text });
  }
  return out;
}

function ledgerStepSpent(work: VenueWork, step: string): number {
  let total = 0;
  for (const account of work.accounts) {
    let before: number | undefined;
    do {
      const page = work.ledger.history(account, { task: work.task, before, limit: 100 });
      for (const item of page.items) {
        if (item.service === "venue" && item.step === step && item.state === "settled" && typeof item.cost === "number") {
          total += item.cost;
        }
      }
      before = page.next;
    } while (before !== undefined);
  }
  return total;
}

export class TranscriptionOffice implements ReplayTranscriptions {
  private listener?: Offer;
  private readonly running = new Set<string>();
  private index?: {
    stamp: string;
    rows: Map<string, CaptionSource>;
    paths: Map<string, CaptionSource>;
    aliases: { id: string; row: CaptionSource }[];
  };
  private full = false;
  private readonly engine: VenueEngine;
  private readonly options: VenueEngineOptions;
  private readonly open: () => boolean;
  private readonly sources: () => Map<string, CaptionSource>;

  constructor(engine: VenueEngine, options: VenueEngineOptions, open: () => boolean, sources: () => Map<string, CaptionSource>) {
    this.engine = engine;
    this.options = options;
    this.open = open;
    this.sources = sources;
  }

  enable() {
    const city = this.options.getCityDid();
    if (!city) throw new Error("The transcription service is unavailable.");
    this.engine.store.manageTranscripts(city);
    this.full = false;
    if (this.listener) this.engine.refreshTranscripts();
  }

  refresh() {
    if (!this.full || !this.open() || !this.listener) return;
    this.full = false;
    this.engine.refreshTranscripts();
  }

  manage(fn: Offer) {
    if (this.listener) throw new Error("A transcription service is already connected.");
    const registered: Offer = (item) => fn(item);
    this.listener = registered;
    this.full = false;
    const city = this.options.getCityDid();
    if (city && this.engine.store.transcriptsManaged(city)) this.engine.refreshTranscripts();
    return () => {
      if (this.listener === registered) delete this.listener;
    };
  }

  private inventory() {
    const { storage } = this.options;
    const stamp = [
      this.options.getCityDid(),
      storage.historyEpoch,
      storage.catalog.lastAdded(),
      storage.catalog.earliestHeldBackReleaseAt(),
    ].join(":");
    if (stamp !== this.index?.stamp || storage.catalog.hasMaturedHeldBack(storage.now())) {
      const rows = this.sources();
      const aliases = [...rows.values()].flatMap((row) => row.aliases.map((id) => ({ id, row })));
      const paths = new Map(aliases.map(({ row, id }) => [recordSlug(id, row.title), row]));
      this.index = { stamp, rows, paths, aliases };
    }
    return this.index;
  }

  offer(ref: string) {
    if (!this.open() || !this.listener || this.full) return;
    const row = this.inventory().rows.get(ref);
    if (!row) return;
    const parts = orderedTakeParts(row.take);
    if (parts.length === 0 || takeDurationMs(row.take, parts) <= 0) return;
    if (!this.listener(descriptor(row, "auto", false))) this.full = true;
  }

  private resolve(href: string, target?: string) {
    if (!this.open() || href.length > 256) return;
    const lang = parseLanguageHint(target);
    if (!lang) return;
    const slug = /^\/archive\/(?:c\/[A-Za-z0-9-]+\/)?b\/([A-Za-z0-9-]+)$/.exec(href)?.[1];
    const city = this.options.getCityDid();
    if (!slug || !city) return;
    const { paths, aliases } = this.inventory();
    const row =
      paths.get(slug) ??
      resolveRecordSlug(
        slug,
        aliases,
        (x) => x.id,
        (x) => x.row.title,
      )?.row;
    if (!row) return;
    const parts = orderedTakeParts(row.take);
    const durationMs = takeDurationMs(row.take, parts);
    if (parts.length === 0 || durationMs <= 0) return;
    return { lang, city, row, parts, durationMs };
  }

  current(item: TranscriptionItem) {
    const found = this.resolve(item.href, item.lang);
    return !!found && sourceVersion(found.row) === item.version;
  }

  private async readBlob(cidText: string) {
    try {
      return await this.options.readBlob(Cid.parse(cidText));
    } catch {
      return undefined;
    }
  }

  private unchanged(row: CaptionSource) {
    if (!this.open()) return false;
    const fresh = this.inventory().rows.get(row.take.ref);
    return !!fresh && sourceVersion(fresh) === sourceVersion(row);
  }

  private async inspect(href: string, target?: string) {
    const found = this.resolve(href, target);
    if (!found) return;
    const { city, row, lang, parts, durationMs } = found;
    const source = await readCaptionSource(city, row.take, row.tracks, (cid) => this.readBlob(cid));
    if (!source || !this.open()) return;
    const currentSegs = normalizeCaptionSegs([...source.segMap.values()]);
    const gaps = transcriptGaps(currentSegs, durationMs);
    const gapCheckHash = takeGapCheckHash(row.take, currentSegs, parts);
    const complete = gaps.length === 0 || this.engine.store.getArchiveEdition(`take-gap:${row.take.ref}`, "")?.sourceHash === gapCheckHash;
    const item = descriptor(row, lang, complete);
    if (!this.unchanged(row)) return;
    return { item, city, row, source, currentSegs, parts, durationMs, gaps, gapCheckHash };
  }

  async request(href: string, lang?: string) {
    return (await this.inspect(href, lang))?.item;
  }

  async step(
    item: TranscriptionItem,
    _answers: readonly string[],
    allowed: () => boolean,
    budgetMicros?: number,
  ): Promise<TranscriptionDecision> {
    const listener = this.listener;
    const permit = () => !!listener && this.listener === listener && this.open() && allowed();
    const key = `${item.version}:${item.lang}`;
    if (!permit() || this.running.has(key)) return { kind: "blocked" };
    this.running.add(key);
    try {
      const data = await this.inspect(item.href, item.lang);
      const store = this.engine.store;
      if (!data || !permit() || !store.transcriptsManaged(data.city) || data.item.version !== item.version || data.item.lang !== item.lang)
        return { kind: "blocked" };
      if (data.item.complete || data.gaps.length === 0) return { kind: "done" };

      const { city, row, source, currentSegs, parts, gaps } = data;
      const now = this.options.now ?? this.options.storage.now;
      const overlapping = parts.filter((p) => gaps.some((g) => p.t0 < g.endMs && p.t0 + p.dur > g.startMs));
      if (overlapping.length === 0) {
        store.saveArchiveEdition(`take-gap:${row.take.ref}`, "", data.gapCheckHash, "", now());
        return { kind: "done" };
      }

      const gapWork = cityArchiveWork(store, this.options.getLedger(), city, `take-gap:${row.take.ref}:${item.version}`);
      if (!gapWork) return { kind: "blocked" };

      const defaultHints = normalizeSttHintLangs(orderedEditionLangs(readLive(this.options.langs)));
      const sttHintLangs = item.lang !== "auto" ? normalizeSttHintLangs([item.lang, ...defaultHints]) : defaultHints;

      const candidates: TranscriptSeg[] = [];
      let spentMicros = 0;

      for (const [index, part] of overlapping.entries()) {
        const partStep = `gap-part-${part.n}-${part.file}`;
        const cached = store.getChatAnswer(gapWork.task, partStep);
        if (cached !== undefined) {
          const parsed = parseCachedPartSegs(cached);
          if (!parsed) return { kind: "blocked" };
          candidates.push(...parsed);
          continue;
        }
        if (!permit()) return { kind: "blocked" };
        if (budgetMicros !== undefined && budgetMicros <= 0) return { kind: "blocked" };
        const bytes = await this.readBlob(part.file);
        if (!bytes || !permit()) return { kind: "blocked" };
        let partSegs: TranscriptSeg[];
        try {
          const tokens = await this.options.transcriber.transcribe(bytes, part.mime || row.take.body.mime || "audio/ogg", sttHintLangs, {
            billing: venueAttempt(gapWork, "transcribe", partStep),
          });
          partSegs = segsOfTokens(
            tokens.map((tok) => ({
              text: tok.text,
              start: tok.startMs,
              end: tok.endMs,
              ...(tok.speaker ? { speaker: tok.speaker } : {}),
            })),
            part.t0,
          );
        } catch {
          spentMicros += ledgerStepSpent(gapWork, partStep);
          return spentMicros > 0 ? { kind: "blocked", spentMicros } : { kind: "blocked" };
        }
        spentMicros += ledgerStepSpent(gapWork, partStep);
        store.saveChatAnswer(gapWork.task, partStep, JSON.stringify(partSegs));
        candidates.push(...partSegs);
        if (index + 1 < overlapping.length) {
          return {
            kind: "progress",
            summary: `Transcribed part ${index + 1} of ${overlapping.length}`,
            ...(spentMicros > 0 ? { spentMicros } : {}),
          };
        }
      }

      if (!permit() || !this.unchanged(row)) {
        return spentMicros > 0 ? { kind: "blocked", spentMicros } : { kind: "blocked" };
      }

      const filled = fillTranscriptGaps(currentSegs, candidates, gaps);
      const added = filled.filter((s) => !source.segMap.has(s.t) && s.text.trim() !== "");
      let savedCid = "";
      let nextSegs = currentSegs;
      if (added.length > 0) {
        const written = await writeGapPatch(
          { made: this.options.made, putCityRecord: this.options.putCityRecord, now },
          row.take.ref,
          source.cityGapPatchSegs,
          added,
        );
        if (!written || !permit()) {
          return spentMicros > 0 ? { kind: "blocked", spentMicros } : { kind: "blocked" };
        }
        savedCid = written;
        for (const s of added) source.segMap.set(s.t, s);
        nextSegs = normalizeCaptionSegs([...source.segMap.values()]);
        const check = await this.inspect(item.href, item.lang);
        if (
          !check ||
          check.item.version !== item.version ||
          !check.row.tracks.some((t) => t.by === city && t.body.file === savedCid && t.body.lang === "") ||
          !permit()
        ) {
          return spentMicros > 0 ? { kind: "blocked", spentMicros } : { kind: "blocked" };
        }
      }
      const nextGapHash = takeGapCheckHash(row.take, nextSegs, parts);
      store.saveArchiveEdition(`take-gap:${row.take.ref}`, "", nextGapHash, savedCid, now());
      if (added.length > 0 && store.captionsManaged(city)) this.engine.refreshCaptions();
      return spentMicros > 0 ? { kind: "done", spentMicros } : { kind: "done" };
    } finally {
      this.running.delete(key);
    }
  }
}
