import { isManuscript } from "@pol/app-kit";
import type { ArcBlock, Block } from "./model.ts";
import { sha256 } from "./sha.ts";

export function legacyCityPair(deck: ArcBlock, city: string | undefined): boolean {
  if (
    !city ||
    (deck.kind !== "deck" && deck.kind !== "recap" && deck.kind !== "article") ||
    deck.articleCredits?.has("en") ||
    deck.articles?.has("en")
  )
    return false;
  const original = deck.articleCredits?.get("");
  const chinese = deck.articleCredits?.get("zh-Hans");
  const key = (deck.deckRef ? sha256(deck.deckRef) : deck.id).slice(0, 32);
  return original?.by === city && original.key === `${key}-orig` && chinese?.by === city && chinese.key === `${key}-zh-Hans`;
}

export function manuscriptLang(deck: ArcBlock, code: string, city: string | undefined): string {
  if (code || !legacyCityPair(deck, city)) return code;
  const art = deck.articles?.get("");
  if (!art || !isManuscript(art)) return code;
  const text = [art.title, art.lead, ...art.sections.flatMap((s) => [s.title, ...s.paragraphs.map((p) => p.text)])].join(" ");
  return /[A-Za-z]/.test(text) && !/[^\p{Script=Latin}\P{Letter}]/u.test(text) ? "en" : code;
}

export function manuscriptStatus(deck: Block, lang: string, city: string | undefined) {
  if (deck.articleCredits?.has(lang) || deck.articles?.has(lang)) return "published";
  if (lang !== "en" || !legacyCityPair(deck, city)) return "missing";
  if (!deck.articles?.has("")) return "pending";
  return manuscriptLang(deck, "", city) === lang ? "published" : "missing";
}

export function manuscriptKeys(deck: Block, city: string | undefined, requested?: string): readonly string[] {
  const paired = legacyCityPair(deck, city);
  if (requested !== undefined) return requested === "en" && paired ? [""] : [requested];
  const known = new Set([...(deck.articleCredits?.keys() ?? []), ...(deck.articles?.keys() ?? [])]);
  const legacy = paired && (!deck.articles?.has("") || manuscriptLang(deck, "", city) === "en");
  return [...new Set(["en", ...(legacy ? [""] : []), "zh-Hans", ...[...known].filter(Boolean), ""])].filter((key) => known.has(key));
}
