import { sliceWellFormed } from "rakazo-context";

export const CHAT_DIGEST_MAX_CHARS = 24_000;

export const SENDERS_TEXT =
  "Each input may start with a <sender> block: its kind (person | agent | subagent | approval | webhook), a stable id, and a name. " +
  "Attribute every input by it. A message in a shared group thread may carry a <chat> block showing what members or bots " +
  "said since you were last addressed; use it as context and answer the current request.";

const CHAT_OPEN = "<chat>\n";
const CHAT_CLOSE = "\n</chat>";
const FENCE_CLOSE = "<<< END_UNTRUSTED_EXTERNAL_DATA >>>";

export function formatChatDigest(
  entries: readonly { readonly author: string; readonly kind: "person" | "agent" | "system"; readonly text: string }[],
  maxChars = CHAT_DIGEST_MAX_CHARS,
): string {
  if (entries.length === 0) return "";
  const limit = Math.max(CHAT_OPEN.length + CHAT_CLOSE.length + 32, Math.floor(maxChars));
  const rawLines = entries.map((e) => `[${e.kind}:${e.author}] ${e.text.trim()}`);
  const full = `${CHAT_OPEN}${rawLines.join("\n")}${CHAT_CLOSE}`;
  if (full.length <= limit) return full;

  const bodyBudget = limit - CHAT_OPEN.length - CHAT_CLOSE.length;
  const kept: string[] = [];
  let used = 0;
  let omitted = rawLines.length;
  for (let i = rawLines.length - 1; i >= 0; i--) {
    const line = rawLines[i] ?? "";
    const markerReserve = i > 0 ? `[... ${i} earlier group messages omitted ...]\n`.length : 0;
    const sep = kept.length > 0 ? 1 : 0;
    if (used + sep + line.length + markerReserve <= bodyBudget) {
      kept.push(line);
      used += sep + line.length;
      omitted = i;
      continue;
    }
    if (kept.length === 0) {
      const avail = Math.max(16, bodyBudget - markerReserve - 16);
      kept.push(`${sliceWellFormed(line, avail)}... [truncated]`);
      omitted = i;
    }
    break;
  }
  kept.reverse();
  if (omitted > 0) kept.unshift(`[... ${omitted} earlier group messages omitted ...]`);
  const body = kept.join("\n");
  const bounded = body.length <= bodyBudget ? body : sliceWellFormed(body, bodyBudget);
  return `${CHAT_OPEN}${bounded}${CHAT_CLOSE}`;
}

export function formatSenderHeader(opts: {
  readonly kind: "person" | "agent" | "subagent" | "approval" | "webhook";
  readonly id: string;
  readonly name?: string;
  readonly threadId?: string;
}): string {
  const attrs = [`kind="${opts.kind}"`, `id="${opts.id.replace(/"/g, "'")}"`];
  if (opts.name) attrs.push(`name="${opts.name.replace(/"/g, "'")}"`);
  if (opts.threadId) attrs.push(`thread="${opts.threadId.replace(/"/g, "'")}"`);
  return `<sender ${attrs.join(" ")} />`;
}

export function stripSenderEnvelope(raw: string): string {
  let out = raw;
  if (out.startsWith("<<< UNTRUSTED_EXTERNAL_DATA ")) {
    const closeIdx = out.indexOf(FENCE_CLOSE);
    if (closeIdx !== -1) {
      const inside = out.slice(0, closeIdx);
      if (inside.includes(">>>\n<chat>") && inside.includes("</chat>")) {
        out = out.slice(closeIdx + FENCE_CLOSE.length).trimStart();
      }
    }
  }
  if (out.startsWith("<chat")) {
    const closeIdx = out.indexOf("</chat>");
    if (closeIdx !== -1) out = out.slice(closeIdx + "</chat>".length).trimStart();
  }
  return out.replace(/^<sender\b[^>]*\/>\s*/m, "");
}

/** Whether an input came from the Bot's own work, a subagent or an approved call, and not from anyone in the thread. */
export function isWorkReport(raw: string): boolean {
  return /^<sender kind="(?:subagent|approval)"/.test(raw);
}
