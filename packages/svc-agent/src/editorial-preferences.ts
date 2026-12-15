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
