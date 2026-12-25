export const SENDERS_TEXT =
  "Each input may start with a <sender> block: its kind (person | agent | subagent | approval | webhook), a stable id, and a name. " +
  "Attribute every input by it. A message in a shared group thread may carry a <chat> block showing what members or bots " +
  "said since you were last addressed; use it as context and answer the current request.";

export function formatChatDigest(
  entries: readonly { readonly author: string; readonly kind: "person" | "agent" | "system"; readonly text: string }[],
): string {
  if (entries.length === 0) return "";
  const lines = entries.map((e) => `[${e.kind}:${e.author}] ${e.text.trim()}`).join("\n");
  return `<chat>\n${lines}\n</chat>`;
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
