import {
  type ArchiveTranslation,
  parseCueTranslations,
  sentenceBatches,
  type TakeBody,
  type TranscriptSeg,
  translationLang,
} from "@pol/app-kit/kinds";
import { readLive } from "@pol/boot/config";
import { recordSlug, resolveRecordSlug } from "@pol/contract/routes";
import { Cid } from "@pol/zu";
import { type ActiveRecord, orderedEditionLangs, sha256Hex } from "./archive-editions.ts";
import { chatStep, cityArchiveWork, type VenueWork } from "./billing.ts";
import { CAPTION_BATCH_SIZE, captionHash, readCaptionSource, translationRequest, writeCaptions } from "./captions.ts";
import { toTraditionalChinese } from "./hant.ts";
import type { VenueEngine, VenueEngineOptions } from "./pipeline.ts";
import { alignReplayCaptions } from "./replay-quality.ts";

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

function append(lines: Map<number, string>, batch: readonly TranscriptSeg[], raw: string) {
  let object: unknown;
  try {
    object = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!object || typeof object !== "object" || !("segs" in object) || !Array.isArray(object.segs) || object.segs.length !== batch.length)
    return false;
  const rows = alignReplayCaptions(batch, parseCueTranslations(batch, object.segs));
  if (!rows) return false;
  for (const { t, text } of rows) lines.set(t, text);
  return true;
}

function unpaid(work: VenueWork, segs: readonly TranscriptSeg[], lang: string, lines: Map<number, string>) {
  const pending = segs.filter((s) => !lines.has(s.t));
  const remaining: TranscriptSeg[] = [];
  const reused = new Set<string>();
  for (let i = 0; i < pending.length; i += CAPTION_BATCH_SIZE) {
    const batch = pending.slice(i, i + CAPTION_BATCH_SIZE);
    const step = chatStep("translate", translationRequest(batch, lang));
    const cached = work.store.getChatAnswer(work.task, step);
    if (cached === undefined) remaining.push(...batch);
    else {
      if (!append(lines, batch, cached)) return;
      reused.add(step);
    }
  }
  for (const account of work.accounts) {
    let before: number | undefined;
    do {
      const page = work.ledger.history(account, { task: work.task, before, limit: 100 });
      if (page.items.some((r) => r.service === "venue" && r.state !== "void" && (r.state !== "settled" || !reused.has(r.step)))) return;
      before = page.next;
    } while (before !== undefined);
  }
  return sentenceBatches(remaining, 10, 12);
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
    const segs = [...source.segMap.values()].sort((a, b) => a.t - b.t);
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
      const lines = tracks.get(lang) ?? new Map<number, string>();
      if (lang !== "zh-Hant" && !data.item.complete) {
        const work = cityArchiveWork(store, this.options.getLedger(), city, `take-tr:${row.take.ref}:${hash}:${lang}`);
        const batches = work && unpaid(work, segs, lang, lines);
        if (!batches || answers.length > batches.length) return { kind: "blocked" };
        for (const [index, batch] of batches.entries()) {
          const raw = answers[index];
          if (raw === undefined) {
            const prompt = translationRequest(batch, lang)
              .messages.map((m) => m.content)
              .join("\n");
            if (prompt.length > 8000 || !permit() || !this.unchanged(row, lang)) return { kind: "blocked" };
            return { kind: "next", prompt };
          }
          if (!append(lines, batch, raw)) return { kind: "blocked" };
        }
      }
      const writer = {
        store,
        made: this.options.made,
        putCityRecord: this.options.putCityRecord,
        now: this.options.now ?? this.options.storage.now,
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
