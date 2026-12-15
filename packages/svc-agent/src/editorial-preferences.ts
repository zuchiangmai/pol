import type { AgentMemoryRow } from "./store.ts";

const openings = new Map([
  ["Open with a speaker example.", "an example from the speaker"],
  ["Open with a question.", "a question"],
  ["Open with the main idea.", "the main idea"],
]);

export const articleOpenings = [...openings.keys()];

export function isArticleOpening(text: string): boolean {
  return openings.has(text);
}

export function articleOpening(memories: readonly AgentMemoryRow[]): string {
  for (const memory of memories) {
    if (memory.skill || memory.origin !== "owner" || memory.kind !== "article") continue;
    const opening = openings.get(memory.text);
    if (opening)
      return `\nPreferred opening for this article: ${opening}. Use it only if supported by the material. The current brief takes precedence.`;
  }
  return "";
}

const preferred = new Map([
  ["example", "an example from the speaker"],
  ["question", "a question"],
  ["idea", "the main idea"],
]);
const directions = new Map([
  ["headings", "Use descriptive section headings."],
  ["short-paragraphs", "Prefer short paragraphs."],
  ["quotes", "Quote only exact, attributable words in the source."],
]);
export function articleDirections(memories: readonly AgentMemoryRow[], styles: readonly string[] = []): string {
  const opening = styles.map((style) => preferred.get(style)).find(Boolean);
  const lead = opening
    ? `\nPreferred opening for this article: ${opening}. Use it only if supported by the material. The current brief takes precedence.`
    : articleOpening(memories);
  const body = styles
    .map((style) => directions.get(style))
    .filter(Boolean)
    .join(" ");
  return body ? lead + "\nWriting preferences for this article only, subject to the source material and current brief: " + body : lead;
}
