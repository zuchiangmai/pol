import {
  type ArchiveTranslation,
  parseCueTranslations,
  type TakeBody,
  type TranscriptSeg,
  type TranslatedSeg,
  translationLang,
} from "@pol/app-kit/kinds";
import { readLive } from "@pol/boot/config";
import { recordSlug, resolveRecordSlug } from "@pol/contract/routes";
import { Cid } from "@pol/zu";
import { type ActiveRecord, orderedEditionLangs, sha256Hex } from "./archive-editions.ts";
import { chatStep, cityArchiveWork, type VenueWork } from "./billing.ts";
import {
  captionHash,
  captionSegmentHashes,
  dedupeByHash,
  normalizeCaptionSegs,
  packTranslationBatches,
  readCaptionSource,
  translationRequest,
  validCaptionSourceSegs,
  writeCaptions,
} from "./captions.ts";
import { toTraditionalChinese } from "./hant.ts";
import type { VenueEngine, VenueEngineOptions } from "./pipeline.ts";
import { alignReplayCaptions } from "./replay-quality.ts";

export const CAPTION_OFFICE_BATCH_MAX_CHARS = 1_800;
export const CAPTION_OFFICE_BATCH_MAX_ITEMS = 60;
const LEGACY_TRANSLATION_MAX_TOKENS = 3_000;

export interface TranslationItem {
  href: string;
  title: string;
  version: string;
  lang: string;
  complete: boolean;
}

type Decision = { kind: "blocked" } | { kind: "done" } | { kind: "next"; prompt: string };
type Offer = (item: TranslationItem) => boolean;

export interface ReplayTranslations {
  enable(): void;
  refresh(): void;
  current(item: TranslationItem): boolean;
  manage(fn: Offer): () => void;
  request(href: string, lang: string): Promise<TranslationItem | undefined>;
  step(item: TranslationItem, answers: readonly string[], allowed: () => boolean): Promise<Decision>;
}

export interface CaptionSource {
  take: ActiveRecord<TakeBody>;
  tracks: readonly ActiveRecord<ArchiveTranslation>[];
  title: string;
  aliases: string[];
}

function sourceVersion(row: CaptionSource) {
  return sha256Hex(
    JSON.stringify([row.take.ref, row.take.body.text?.file, row.tracks.filter((t) => !t.body.lang.trim()).map((t) => t.body.file)]),
  );
}

function descriptor(row: CaptionSource, lang: string, complete: boolean): TranslationItem {
  return {
    href: `/archive/b/${recordSlug(row.aliases[0] ?? "", row.title)}`,
    title: row.title,
    version: sourceVersion(row),
    lang,
    complete,
  };
}

function parseBatch(batch: readonly TranscriptSeg[], raw: string) {
  let object: unknown;
  try {
    object = JSON.parse(raw);
  } catch {
    return;
  }
  if (!object || typeof object !== "object" || !("segs" in object) || !Array.isArray(object.segs) || object.segs.length !== batch.length)
    return;
  return alignReplayCaptions(batch, parseCueTranslations(batch, object.segs));
}

function parseCachedStepAnswer(
  segByT: ReadonlyMap<number, TranscriptSeg>,
  raw: string,
  lang: string,
  expectedStep: string,
): readonly TranslatedSeg[] | undefined {
  let object: unknown;
  try {
    object = JSON.parse(raw);
  } catch {
    return;
  }
  if (!object || typeof object !== "object" || !("segs" in object) || !Array.isArray(object.segs) || object.segs.length === 0) {
    return;
  }
  const seen = new Set<number>();
  const batch: TranscriptSeg[] = [];
  for (const entry of object.segs) {
    if (!entry || typeof entry !== "object" || !("t" in entry) || typeof entry.t !== "number" || !Number.isSafeInteger(entry.t)) {
      return;
    }
    if (seen.has(entry.t)) return;
    const src = segByT.get(entry.t);
    if (!src) return;
    seen.add(entry.t);
    batch.push(src);
  }
  batch.sort((a, b) => a.t - b.t);
  const req = translationRequest(batch, lang);
  const matchesCurrent = chatStep("translate", req) === expectedStep;
  const matchesLegacy = !matchesCurrent && chatStep("translate", { ...req, maxTokens: LEGACY_TRANSLATION_MAX_TOKENS }) === expectedStep;
  if (!matchesCurrent && !matchesLegacy) return;
  return parseBatch(batch, raw);
}

function unpaid(
  works: readonly VenueWork[],
  allSegs: readonly TranscriptSeg[],
  unique: readonly TranscriptSeg[],
  byHash: ReadonlyMap<string, readonly TranscriptSeg[]>,
  hashes: ReadonlyMap<number, string>,
  lang: string,
  lines: Map<number, string>,
) {
  if (unique.length === 0) return [];
  const segByT = new Map<number, TranscriptSeg>(allSegs.map((s) => [s.t, s]));
  for (const work of works) {
    const recoveredSteps = new Set<string>();
    for (const account of work.accounts) {
      let before: number | undefined;
      do {
        const page = work.ledger.history(account, { task: work.task, before, limit: 100 });
        for (const r of page.items) {
          if (r.service !== "venue" || r.state === "void") continue;
          if (r.state !== "settled") return;
          if (recoveredSteps.has(r.step) || work.store.isStepSplit(work.task, r.step)) continue;
          const cached = work.store.getChatAnswer(work.task, r.step);
          if (cached === undefined) return;
          const rows = parseCachedStepAnswer(segByT, cached, lang, r.step);
          if (!rows) return;
          for (const { t, text } of rows) {
            if (!lines.has(t)) lines.set(t, text);
            const h = hashes.get(t);
            if (h) {
              for (const dup of byHash.get(h) ?? []) {
                if (!lines.has(dup.t)) lines.set(dup.t, text);
              }
            }
          }
          recoveredSteps.add(r.step);
        }
        before = page.next;
      } while (before !== undefined);
    }
  }
  return unique.filter((s) => !lines.has(s.t));
}

export class CaptionOffice implements ReplayTranslations {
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
    if (!city) throw new Error("The translation service is unavailable.");
    this.engine.store.manageCaptions(city);
    this.full = false;
    if (this.listener) this.engine.refreshCaptions();
  }
  refresh() {
    if (!this.full || !this.open() || !this.listener) return;
    this.full = false;
    this.engine.refreshCaptions();
  }
  manage(fn: Offer) {
    if (this.listener) throw new Error("A translation service is already connected.");
    const registered: Offer = (item) => fn(item);
    this.listener = registered;
    this.full = false;
    const city = this.options.getCityDid();
    if (city && this.engine.store.captionsManaged(city)) this.engine.refreshCaptions();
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
  offer(ref: string, lang: string, hansReady: boolean) {
    if (!this.open() || !this.listener || this.full) return;
    const row = this.inventory().rows.get(ref);
    if (row && !this.listener(descriptor(row, lang === "zh-Hant" && !hansReady ? "zh-Hans" : lang, false))) this.full = true;
  }
  private resolve(href: string, target: string) {
    if (!this.open() || href.length > 256 || !target.match(/^[A-Za-z0-9-]{1,40}$/)) return;
    const lang = translationLang(target);
    const languages = orderedEditionLangs(readLive(this.options.langs));
    if (!languages.includes(lang) && !(lang === "zh-Hans" && languages.includes("zh-Hant"))) return;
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
    if (row) return { lang, languages, city, row };
  }
  current(item: TranslationItem) {
    const found = this.resolve(item.href, item.lang);
    return !!found && sourceVersion(found.row) === item.version;
  }
  private async inspect(href: string, target: string) {
    const found = this.resolve(href, target);
    if (!found) return;
    const { city, row, lang, languages } = found;
    const source = await readCaptionSource(city, row.take, row.tracks, (cid) => this.options.readBlob(Cid.parse(cid)), lang);
    const tracks = await source?.translations();
    if (!source || !tracks || !source.segMap.size || !this.open()) return;
    const segs = normalizeCaptionSegs([...source.segMap.values()]);
    if (!validCaptionSourceSegs(segs)) return;
    const hash = captionHash(segs);
    const full = (code: string) => tracks.get(code)?.size === segs.length;
    const code = lang === "zh-Hant" && !full(lang) && !full("zh-Hans") ? "zh-Hans" : lang;
    const item = descriptor(row, code, full(code));
    if (!this.unchanged(row, lang)) return;
    return { item, city, segs, hash, row, tracks, languages };
  }
  private unchanged(row: CaptionSource, lang: string) {
    if (!this.open()) return false;
    const fresh = this.inventory().rows.get(row.take.ref);
    const relevant = (r: CaptionSource) =>
      r.tracks
        .filter(
          (t) => !t.body.lang.trim() || translationLang(t.body.lang) === lang || (lang.startsWith("zh-") && t.body.lang.startsWith("zh")),
        )
        .map((t) => t.cid)
        .join(",");
    return !!fresh && fresh.take.cid === row.take.cid && relevant(fresh) === relevant(row);
  }
  async request(href: string, lang: string) {
    return (await this.inspect(href, lang))?.item;
  }
  async step(item: TranslationItem, answers: readonly string[], allowed: () => boolean): Promise<Decision> {
    const listener = this.listener;
    const permit = () => !!listener && this.listener === listener && this.open() && allowed();
    const key = `${item.version}:${item.lang}`;
    if (!permit() || this.running.has(key)) return { kind: "blocked" };
    this.running.add(key);
    try {
      const data = await this.inspect(item.href, item.lang);
      const store = this.engine.store;
      if (!data || !permit() || !store.captionsManaged(data.city) || data.item.version !== item.version || data.item.lang !== item.lang)
        return { kind: "blocked" };
      const { row, segs, hash, tracks, languages, city } = data;
      const lang = item.lang;
      const now = this.options.now ?? this.options.storage.now;
      const hashes = captionSegmentHashes(segs);
      const lines = new Map(tracks.get(lang) ?? []);
      if (lang !== "zh-Hant" && !data.item.complete) {
        if (answers.length === 0 && segs.some((s) => !lines.has(s.t))) {
          const missingSegs = segs.filter((s) => !lines.has(s.t));
          const missingHashes = missingSegs.map((s) => hashes.get(s.t)).filter((h): h is string => h !== undefined);
          const cached = store.getTranslations(city, "caption", lang, missingHashes);
          if (
            missingSegs.every((seg) => {
              const h = hashes.get(seg.t);
              return h !== undefined && cached.has(h);
            })
          ) {
            for (const seg of missingSegs) {
              const h = hashes.get(seg.t);
              const hit = h ? cached.get(h) : undefined;
              if (hit) lines.set(seg.t, hit);
            }
          }
        }
        if (segs.some((s) => !lines.has(s.t))) {
          const contentWork = cityArchiveWork(store, this.options.getLedger(), city, `take-tr:${hash}:${lang}`);
          const legacyWork = cityArchiveWork(store, this.options.getLedger(), city, `take-tr:${row.take.ref}:${hash}:${lang}`);
          const { unique, byHash } = dedupeByHash(
            segs.filter((s) => !lines.has(s.t)),
            hashes,
          );
          const remaining =
            contentWork && legacyWork ? unpaid([contentWork, legacyWork], segs, unique, byHash, hashes, lang, lines) : undefined;
          if (!remaining) return { kind: "blocked" };
          const batches = packTranslationBatches(remaining, {
            maxChars: CAPTION_OFFICE_BATCH_MAX_CHARS,
            maxItems: CAPTION_OFFICE_BATCH_MAX_ITEMS,
          });
          if (answers.length > batches.length) return { kind: "blocked" };
          for (const [index, batch] of batches.entries()) {
            const raw = answers[index];
            if (raw === undefined) {
              const prompt = translationRequest(batch, lang)
                .messages.map((m) => m.content)
                .join("\n");
              if (prompt.length > 8000 || !permit() || !this.unchanged(row, lang)) return { kind: "blocked" };
              return { kind: "next", prompt };
            }
            const rows = parseBatch(batch, raw);
            if (!rows) return { kind: "blocked" };
            for (const { t, text } of rows) {
              const h = hashes.get(t);
              if (h) {
                for (const dup of byHash.get(h) ?? []) lines.set(dup.t, text);
              } else {
                lines.set(t, text);
              }
            }
          }
        }
        const existingCached = store.getTranslations(city, "caption", lang, [...hashes.values()]);
        const entries: { readonly sourceHash: string; readonly translated: string }[] = [];
        const seenHashes = new Set<string>();
        for (const seg of segs) {
          const h = hashes.get(seg.t);
          const text = lines.get(seg.t);
          if (h && text && !existingCached.has(h) && !seenHashes.has(h)) {
            seenHashes.add(h);
            entries.push({ sourceHash: h, translated: text });
          }
        }
        if (entries.length > 0) store.saveTranslations(city, "caption", lang, entries, now());
      }
      const writer = {
        store,
        made: this.options.made,
        putCityRecord: this.options.putCityRecord,
        now,
      };
      const write = async (code: string, translation: Map<number, string>, current: CaptionSource) => {
        if (!permit() || !this.unchanged(current, code)) return;
        const file = await writeCaptions(writer, row.take.ref, code, segs, translation, hash);
        if (!file || !permit()) return;
        const check = await this.inspect(item.href, code);
        if (!check || check.item.version !== item.version || check.item.lang !== code || !check.item.complete || !permit()) return;
        if (!check.row.tracks.some((t) => t.by === city && t.body.file === file && t.body.lang === code)) return;
        return check;
      };
      if (lang !== "zh-Hant" && !data.item.complete) {
        if (!(await write(lang, lines, row))) return { kind: "blocked" };
      }
      if (lang === "zh-Hant" || (lang === "zh-Hans" && languages.includes("zh-Hant"))) {
        const source = await this.inspect(item.href, "zh-Hant");
        if (!source || !permit() || source.item.version !== item.version) return { kind: "blocked" };
        if (!source.item.complete) {
          const hant = source.tracks.get("zh-Hant") ?? new Map<number, string>();
          for (const [t, text] of source.tracks.get("zh-Hans") ?? []) if (!hant.has(t)) hant.set(t, toTraditionalChinese(text));
          if (!(await write("zh-Hant", hant, source.row))) return { kind: "blocked" };
        }
      }
      return { kind: "done" };
    } finally {
      this.running.delete(key);
    }
  }
}
