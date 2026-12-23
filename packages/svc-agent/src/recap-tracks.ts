import { automaticArticle, cityArticle, normalizeArticleLang, s } from "@pol/app-kit";
import { articleStyles } from "./turn-context.ts";

const LanguageRequest = s.object({
  language: s.text(35),
  subtitleLanguages: s.optional(s.array(s.text(35), 8)),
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
  if (!Request.is(input)) throw new Error("Provide a brief and one article language.");
  return {
    brief: input.brief,
    ...(input.keepOriginal ? { keepOriginal: true } : {}),
    allowTranscriptOnly: input.allowTranscriptOnly === true,
    language: language(input.language),
    subtitleLanguages: [...new Set((input.subtitleLanguages ?? []).map(language))],
  };
}
