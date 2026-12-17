import { CATALOG_TEXT } from "../../catalog.ts";
import type { Deck } from "./deck.ts";

const SAMPLE_PAGES = 32;

export async function documentExcerpt(deck: Pick<Deck, "count" | "text">): Promise<string> {
  const count = Math.min(deck.count, SAMPLE_PAGES);
  const seen = new Set<string>();
  const pages: string[] = [];
  let left = CATALOG_TEXT;
  for (let i = 0; i < count && left > 0; i++) {
    const index = count === 1 ? 0 : Math.round((i * (deck.count - 1)) / (count - 1));
    const raw = await deck.text(index, false).catch(() => "");
    const text = raw.replace(/[^\S\n]+/gu, " ").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const budget = Math.max(i === 0 ? 600 : 0, Math.floor(left / (count - i)));
    const part = text.slice(0, Math.min(left, budget)).replace(/[\uD800-\uDBFF]$/, "");
    if (!part) continue;
    pages.push(part);
    left -= part.length + 1;
  }
  return pages.join("\n");
}
