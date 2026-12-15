import { inChat, projectChat } from "./chat.ts";
import type { DemosSnapshot, DemosTaskDetail } from "./model.ts";
import { MAX_CACHED_TASKS_ITEMS } from "./storage.ts";
import type { DemosHomeTurn } from "./turns.ts";

type MessageTurn = Extract<DemosHomeTurn, { readonly kind: "user" | "assistant" }>;

export interface MessageHit {
  readonly key: string;
  readonly bot: string;
  readonly botName: string;
  readonly sender: MessageTurn["kind"];
  readonly at: number;
  readonly text: string;
}

function visibleParts(turn: MessageTurn): readonly string[] {
  if (turn.kind === "user") {
    if (turn.seq <= 0 || turn.resumed) return [];
    const names = turn.attachments.filter((name) => name !== "Selected-draft.md");
    return [turn.text.replace(/\n\/events\/\S+$/, ""), ...names];
  }
  if (turn.streaming) return [];
  return [turn.text.replace(/\[([^[\]\n]+)\]\([^)\s]+\)/g, "$1").replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`/g, "$1$2$3")];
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
  for (const { id, name } of snap.bots) {
    if ((bot !== undefined && bot !== id) || snap.hiddenBots.includes(id)) continue;
    const history = tasks.filter((task) => task.bot === id);
    const active = snap.active?.bot === id ? snap.active : history.find((task) => inChat(task) !== false);
    for (const { key, turn, task } of projectChat(active, history.slice(0, MAX_CACHED_TASKS_ITEMS)).rows) {
      if (task.tainted || turn.seq < 0 || !task.events.length) continue;
      if (turn.kind !== "user" && turn.kind !== "assistant") continue;
      for (const part of visibleParts(turn)) {
        const text = part.replace(/\s+/g, " ");
        const match = pattern.exec(text);
        if (!match) continue;
        hits.push({ key, bot: id, botName: name, sender: turn.kind, at: turn.at, text: excerpt(text, match) });
        break;
      }
    }
  }
  return hits.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}
