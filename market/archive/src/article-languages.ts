import { isManuscript, translationLang } from "@pol/app-kit";
import type { LinkedArticle } from "./article.ts";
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
  const text = [art.title, art.subtitle, art.lead, ...art.sections.flatMap((s) => [s.title, ...s.paragraphs.map((p) => p.text)])].join(" ");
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

export function inferredEditionLang(
  block: Pick<ArcBlock, "kind" | "id" | "deckRef" | "articles" | "articleCredits">,
  key: string,
  art?: LinkedArticle,
): string {
  if (key !== "") return translationLang(key);
  const credited = block.articleCredits?.get("")?.language;
  if (credited) return translationLang(credited);
  if (!art) return "";
  const sample = [art.title, art.subtitle, art.lead, art.sections[0]?.title, art.sections[0]?.paragraphs[0]?.text]
    .filter(Boolean)
    .join(" ");
  if (/[\u4e00-\u9fff]/u.test(sample)) return "zh-Hans";
  if (/[A-Za-z]/.test(sample)) return "en";
  return "";
}

export function preferredManuscript(
  block: Pick<ArcBlock, "kind" | "id" | "deckRef" | "articles" | "articleCredits">,
  uiLang: string,
): LinkedArticle | undefined {
  const map = block.articles;
  if (!map?.size) return undefined;
  const entries = [...map.entries()].map(([key, art]) => ({
    key,
    art,
    effective: inferredEditionLang(block, key, art),
  }));
  return preferredEdition(entries, uiLang)?.art;
}

export function preferredEdition<E extends { key: string; effective: string }>(entries: readonly E[], uiLang: string): E | undefined {
  const raw = uiLang.trim();
  const target = raw === "" ? "en" : translationLang(raw);
  const base = target.split("-")[0]?.toLowerCase() ?? "";
  const family = target.startsWith("zh") ? ["zh-Hans", "zh-Hant"] : base ? [base] : [];
  for (const candidate of [target, ...family]) {
    if (!candidate) continue;
    const exactKey = entries.find((e) => e.key === candidate);
    if (exactKey) return exactKey;
    const low = candidate.toLowerCase();
    const byEffective = entries.find((e) => e.effective.toLowerCase() === low || e.effective.split("-")[0]?.toLowerCase() === low);
    if (byEffective) return byEffective;
  }
  for (const fallback of ["en", ""]) {
    const direct = entries.find((e) => e.key === fallback);
    if (direct) return direct;
    if (fallback !== "") {
      const byEffective = entries.find((e) => e.effective === fallback);
      if (byEffective) return byEffective;
    }
  }
  return entries[0];
}
