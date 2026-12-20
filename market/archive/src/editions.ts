import {
  type CreatorCredits,
  cell,
  isManuscript,
  type Manuscript,
  manuscriptTranslationFields,
  sentenceBatches,
  stillTranslates,
  type TranslationFile,
  translationLang,
} from "@pol/app-kit";
import { manuscriptKeys, manuscriptStatus } from "./article-languages.ts";
import { pairedArticleBlockOf } from "./fold.ts";
import type { Archive, TranslateProgress } from "./model.ts";
import type { ArchiveServices } from "./services.ts";

const TRANSLATE_REQUESTS_PER_SAVE = 4;
const MAX_LANGUAGES_PER_ITEM = 20;
const MAX_DRAFTS = 20;
const DENIED = "You don’t have permission.";
const CHANGED = "The recording changed. Try again.";
const MISSING = "Item not found";
const FAILED = "Couldn’t generate. Try again.";

export { sentenceBatches };

interface EditionOptions {
  readonly services: ArchiveServices;
  readonly city: string;
  active(): boolean;
  read(): Archive;
  loadTranscript(id: string, lang: string): Promise<void>;
  saveTranscript(id: string, file: TranslationFile, check: () => void): Promise<void>;
  saveArticle(id: string, lang: string, article: Manuscript, credits: CreatorCredits | undefined, check: () => void): Promise<void>;
}

type Part = "transcript" | "article";
type Result = { done: number; total: number };
interface Line {
  readonly t: number;
  readonly text: string;
  readonly limit?: number;
}

export function recordingEditions(options: EditionOptions) {
  const { services, city, read } = options;
  const progress = cell<ReadonlyMap<string, TranslateProgress>>(new Map());
  const running = new Map<string, Map<string, Promise<Result>>>();
  const drafts = new Map<string, Map<number, string>>();
  const update = (id: string, value?: TranslateProgress) => {
    const next = new Map(progress.getSnapshot());
    if (value) next.set(id, value);
    else next.delete(id);
    progress.set(next);
  };

  const run = async (id: string, lang: string, part: Part, actor: string, stop?: AbortSignal, sourceLang?: string): Promise<Result> => {
    const current = () => {
      const w = read();
      if (!options.active() || !actor || actor !== w.me || w.here?.id !== city || w.closed) throw new Error(DENIED);
      if (!services.policy(city).on) throw new Error("AI isn’t turned on in this city.");
      if (part === "article") {
        const b = w.blocks.get(id);
        if (b?.kind !== "deck" && b?.kind !== "recap" && b?.kind !== "article") throw new Error(MISSING);
        if (!b.may.see || b.archived || b.private || b.waiting || b.state !== "open") throw new Error(DENIED);
      } else {
        const tape = w.tapes.get(id);
        if (!tape) throw new Error(MISSING);
        if (tape.reel) throw new Error(DENIED);
        for (const b of w.blocks.values()) {
          if (b.take !== id || (b.kind !== "audio" && b.by !== tape.by)) continue;
          if (!b.may.see || b.private || b.waiting || b.state !== "open") throw new Error(DENIED);
        }
      }
      return w;
    };
    const generate = async (
      pending: readonly Line[],
      check: () => void,
      accept: (t: number, text: string) => void,
      save?: () => Promise<void>,
    ) => {
      const total = pending.length;
      let done = 0;
      let unsaved = 0;
      update(id, { lang, done, total });
      try {
        for (const batch of sentenceBatches(pending)) {
          if (stop?.aborted) break;
          check();
          const response = await services.translate({ lang, segs: batch, article: part === "article" });
          check();
          const byTime = new Map(batch.map((s) => [s.t, s]));
          for (const row of response.segs) {
            const line = byTime.get(row.t);
            if (!line || !row.text.trim() || row.text.length > (line.limit ?? 4000)) continue;
            byTime.delete(row.t);
            accept(row.t, row.text);
            done++;
          }
          if (byTime.size === batch.length) throw new Error(FAILED);
          unsaved++;
          update(id, { lang, done, total });
          if (save && unsaved >= TRANSLATE_REQUESTS_PER_SAVE && done < total) {
            unsaved = 0;
            await save();
          }
        }
      } finally {
        if (unsaved && save) await save();
      }
      return { done, total };
    };
    if (part === "article") {
      const snap = current();
      const targetBlock = snap.blocks.get(id);
      const block = targetBlock ? pairedArticleBlockOf(snap.blocks, targetBlock) : undefined;
      if (!targetBlock || !block) throw new Error(MISSING);
      const status = manuscriptStatus(block, lang, city);
      if (status === "published") return { done: 0, total: 0 };
      if (status === "pending") throw new Error(MISSING);
      const articles = block.articles;
      const keys = sourceLang === undefined ? manuscriptKeys(block, city) : [sourceLang];
      const source =
        articles &&
        keys.find((code) => {
          const article = articles.get(code);
          return article && isManuscript(article);
        });
      const article = source !== undefined && articles?.get(source);
      if (!article || source === undefined) throw new Error(MISSING);
      const check = () => {
        const liveSnap = current();
        const liveTarget = liveSnap.blocks.get(id);
        const live = liveTarget ? pairedArticleBlockOf(liveSnap.blocks, liveTarget) : undefined;
        if (
          !liveTarget ||
          !live ||
          liveTarget.revision !== targetBlock.revision ||
          live.revision !== block.revision ||
          manuscriptStatus(live, lang, city) !== "missing"
        )
          throw new Error(CHANGED);
      };
      const key = JSON.stringify([actor, id, block.revision, source, lang]);
      const fields = manuscriptTranslationFields(article);
      const draft = drafts.get(key) ?? new Map<number, string>();
      drafts.set(key, draft);
      if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value ?? "");
      const result = await generate(
        fields.lines.filter((line) => !draft.has(line.t)),
        check,
        (t, text) => draft.set(t, text),
      );
      if (draft.size === fields.lines.length && !stop?.aborted) {
        check();
        const sourceEdition = block.articleCredits?.get(source);
        const sourceCredits = sourceEdition?.declaredCredits ?? sourceEdition;
        await options.saveArticle(
          id,
          lang,
          fields.build(draft),
          {
            ...(sourceCredits?.creator ? { creator: sourceCredits.creator } : {}),
            ...(sourceCredits?.creditText ? { creditText: sourceCredits.creditText } : {}),
            ...(sourceCredits?.contributor ? { contributor: sourceCredits.contributor } : {}),
            ...(draft.size > 0 ? { agent: [{ name: "Archive", roleName: "Translation" }] } : {}),
          },
          check,
        );
        drafts.delete(key);
      }
      return result;
    }
    current();
    await options.loadTranscript(id, lang);
    const tape = current().tapes.get(id);
    if (!tape?.segs.length) throw new Error(MISSING);
    let revision = tape.revision;
    const check = () => {
      if (current().tapes.get(id)?.revision !== revision) throw new Error(CHANGED);
    };
    const existing = tape.langs.get(lang);
    const merged = new Map<number, { t: number; text: string; of: string }>();
    const pending = tape.segs.filter((line) => {
      const had = existing?.get(line.t);
      if (!had?.text.trim() || !stillTranslates(had.of, line.text)) return true;
      merged.set(line.t, { t: line.t, text: had.text, of: had.of || line.text });
      return false;
    });
    if (!pending.length) return { done: 0, total: 0 };
    const byTime = new Map(pending.map((line) => [line.t, line.text]));
    const save = async () => {
      check();
      const segs = [...merged.values()].sort((a, b) => a.t - b.t);
      await options.saveTranscript(id, { lang, segs }, check);
      revision = current().tapes.get(id)?.revision;
    };
    return generate(pending, check, (t, text) => merged.set(t, { t, text, of: byTime.get(t) ?? "" }), save);
  };

  const translate = (id: string, asked: string, stop?: AbortSignal, part: Part = "transcript", sourceLang?: string): Promise<Result> => {
    const snapshot = read();
    if (part === "transcript" && !snapshot.tapes.has(id)) return Promise.reject(new Error(MISSING));
    const actor = snapshot.me;
    const lang = translationLang(asked);
    const key = JSON.stringify([actor, part, id]);
    const jobs = running.get(key) ?? new Map<string, Promise<Result>>();
    const existing = jobs.get(lang);
    if (existing) return existing;
    if (jobs.size >= MAX_LANGUAGES_PER_ITEM) return Promise.reject(new Error(FAILED));
    const previous = [...jobs.values()].at(-1);
    const result = Promise.resolve(previous)
      .catch(() => undefined)
      .then(() => run(id, lang, part, actor, stop, sourceLang))
      .finally(() => {
        jobs.delete(lang);
        if (!jobs.size) running.delete(key);
        update(id);
      });
    jobs.set(lang, result);
    running.set(key, jobs);
    return result;
  };

  return { progress, translate };
}
