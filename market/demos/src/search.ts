import { inChat, projectChat } from "./chat.ts";
import type { DemosSnapshot, DemosTaskDetail } from "./model.ts";
import { MAX_CACHED_TASKS_ITEMS } from "./storage.ts";
import type { DemosHomeTurn } from "./turns.ts";

export interface MessageHit {
  readonly key: string;
  readonly bot: string;
  readonly at: number;
  readonly text: string;
}

function messageText(turn: DemosHomeTurn): string {
  if (turn.kind === "user" && turn.seq > 0 && !turn.resumed) return turn.text.replace(/\n\/events\/\S+$/, "");
  if (turn.kind !== "assistant" || turn.streaming) return "";
  return turn.text.replace(/\[([^[\]\n]+)\]\([^)\s]+\)/g, "$1").replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`/g, "$1$2$3");
}

function excerpt(text: string, match: RegExpExecArray): string {
  const start = Math.max(0, match.index - 48);
  const end = match.index + match[0].length + 64;
  const part = text.slice(start, end).replace(/^\p{Surrogate}|\p{Surrogate}$/gu, "");
  return (start ? "…" : "") + part + (end < text.length ? "…" : "");
}

export function searchMessages(snap: DemosSnapshot, tasks: readonly DemosTaskDetail[], query: string, bot?: string): MessageHit[] {
  const needle = query.trim().replace(/\s+/g, " ");
  if (!needle || !snap.ready) return [];
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const hits: MessageHit[] = [];
  for (const { id } of snap.bots) {
    if ((bot !== undefined && bot !== id) || snap.hiddenBots.includes(id)) continue;
    const history = tasks.filter((task) => task.bot === id);
    const active = snap.active?.bot === id ? snap.active : history.find((task) => inChat(task) !== false);
    for (const { key, turn, task } of projectChat(active, history.slice(0, MAX_CACHED_TASKS_ITEMS)).rows) {
      if (task.tainted || turn.seq < 0 || !task.events.length) continue;
      const text = messageText(turn).replace(/\s+/g, " ");
      const match = pattern.exec(text);
      if (match) hits.push({ key, bot: id, at: turn.at, text: excerpt(text, match) });
    }
  }
  return hits.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}
