import {
  automaticArticle,
  cityArticle,
  hashCommandInput,
  normalizeArticleLang,
  parseCueTranslations,
  s,
  sentenceBatches,
  stillTranslates,
  TRANSLATE_PROMPT,
  type TranslationFile,
  translationInput,
} from "@pol/app-kit";
import type { HostAttachmentStore, HostModelCallInput, HostModelCallOutput } from "./deck-audio.ts";

import { articleStyles } from "./turn-context.ts";

const LanguageRequest = s.object({
  language: s.text(35),
  subtitleLanguages: s.array(s.text(35), 8),
  existingArticle: s.optional(s.boolean()),
  keepOriginal: s.optional(s.boolean()),
  allowTranscriptOnly: s.optional(s.boolean()),
  useOpening: s.optional(s.boolean()),
  articleStyles: s.optional(articleStyles),
});
const Trigger = s.object({ manual: s.boolean(), article: LanguageRequest });
const Request = s.object({
  keepOriginal: s.optional(s.boolean()),
  allowTranscriptOnly: s.optional(s.boolean()),
  brief: s.text(3000),
  language: s.text(35),
  subtitleLanguages: s.optional(s.array(s.text(35), 8)),
});
export function personalArticle(trigger?: string) {
  if (!trigger) return;
  const event: unknown = JSON.parse(trigger);
  return Trigger.is(event) && (event.manual || automaticArticle(trigger) || cityArticle(trigger)) ? event.article : undefined;
}
const Edition = s.object({ manual: s.boolean(), parentJob: s.text(200), article: LanguageRequest });
export function siblingEdition(trigger: string, candidate?: string) {
  if (!candidate) return false;
  const a: unknown = JSON.parse(trigger);
  const b: unknown = JSON.parse(candidate);
  return (
    Edition.is(a) &&
    Edition.is(b) &&
    a.manual &&
    b.manual &&
    !!a.parentJob &&
    a.parentJob === b.parentJob &&
    a.article.language !== b.article.language
  );
}
function language(code: string) {
  const lang = normalizeArticleLang(code);
  if (!lang || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang)) throw new Error("Use a language code such as zh-Hans, en or th.");
  return lang;
}
export function articleRequest(input: unknown) {
  if (!Request.is(input)) throw new Error("Provide a brief, one article language and optional subtitle languages.");
  return {
    brief: input.brief,
    ...(input.keepOriginal ? { keepOriginal: true } : {}),
    allowTranscriptOnly: input.allowTranscriptOnly === true,
    language: language(input.language),
    subtitleLanguages: [...new Set(input.subtitleLanguages?.map(language))],
  };
}

type Cue = { readonly t: number; readonly text: string };
const Cached = s.object({ items: s.array(s.object({ key: s.text(64), text: s.text(4000) }), 12000) });
const Response = s.object({ segs: s.array(s.object({ t: s.int(), text: s.text(4000) }), 40) });
export function trackPath(lang: string) {
  return "inputs/subtitles-" + language(lang) + ".json";
}
export async function translateCaptions(
  ctx: {
    readonly archived?: (lang: string) => Promise<TranslationFile | undefined>;
    readonly jobId: string;
    readonly attachments: HostAttachmentStore;
    readonly signal: AbortSignal;
    readonly callModel?: (input: HostModelCallInput) => Promise<HostModelCallOutput>;
  },
  cues: readonly Cue[],
  languages: readonly string[],
) {
  if (!cues.length || new Set(cues.map((c) => c.t)).size !== cues.length)
    throw new Error("Review missing or duplicate caption times before translation.");
  const tracks = [];
  for (const lang of languages) {
    const path = trackPath(lang);
    const cached = ctx.attachments.readFile(ctx.jobId, path);
    const raw: unknown = cached ? JSON.parse(Buffer.from(cached).toString("utf8")) : undefined;
    const values = new Map(Cached.is(raw) ? raw.items.map((v) => [v.key, v.text]) : []);
    const items = cues.map((c) => ({ ...c, key: hashCommandInput({ lang, t: c.t, text: c.text }) }));
    const existing = await ctx.archived?.(lang);
    if (existing && normalizeArticleLang(existing.lang) === lang) {
      const byTime = new Map(existing.segs.map((line) => [line.t, line]));
      for (const item of items) {
        const archived = byTime.get(item.t);
        if (archived?.text.trim() && archived.text.length <= 4000 && stillTranslates(archived.of, item.text))
          values.set(item.key, archived.text);
      }
    }
    const missing = items.filter((c) => !values.has(c.key));
    for (const batch of sentenceBatches(missing)) {
      ctx.signal.throwIfAborted();
      if (!ctx.callModel) throw new Error("Subtitle translation is unavailable.");
      const user = translationInput(lang, batch);
      const answer = await ctx.callModel({
        slot: "fast",
        think: false,
        maxTokens: user.length > 2000 ? 8000 : 4000,
        messages: [
          { role: "system", content: TRANSLATE_PROMPT },
          { role: "user", content: user },
        ],
      });
      ctx.signal.throwIfAborted();
      const response: unknown = JSON.parse(answer.text.trim().replace(/^```(?:json)?\s*|\s*```$/giu, ""));
      const translated = Response.is(response) ? parseCueTranslations(batch, response.segs) : [];
      if (!Response.is(response) || response.segs.length !== batch.length || translated.length !== batch.length)
        throw new Error("Incomplete subtitle translation for " + lang + ". Retry the missing cues.");
      for (const cue of batch) {
        const line = translated.find((v) => v.t === cue.t);
        if (!line) throw new Error("Subtitle time mismatch.");
        values.set(cue.key, line.text);
      }
      const saved = items.flatMap(({ key }) => {
        const text = values.get(key);
        return text ? [{ key, text }] : [];
      });
      ctx.attachments.stageFiles(ctx.jobId, [{ path, bytes: Buffer.from(JSON.stringify({ items: saved })) }]);
    }
    tracks.push({ lang, lines: items.map((c) => values.get(c.key) ?? "") });
  }
  return tracks;
}
