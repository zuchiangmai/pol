import { ARCHIVE_MCP_READ } from "./tool-results.ts";

export const PI_LIVE_PROGRESS = `
  const archiveMcpRe = ${ARCHIVE_MCP_READ};
  const clipProgress = (value, max = 8192) => {
    if (typeof value === "string") return value.length <= max ? value : value.slice(0, max) + "...[truncated]";
    try {
      const raw = JSON.stringify(value);
      if (!raw || raw.length <= max) return value;
      return raw.slice(0, max) + "...[truncated]";
    } catch {
      return String(value).slice(0, max);
    }
  };
  const summarizeToolOutput = (toolName, result, isError) => {
    const content = result && typeof result === "object" ? result.content : undefined;
    const raw = Array.isArray(content)
      ? content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\\n")
      : typeof content === "string"
        ? content
        : result;
    if (archiveMcpRe.test(toolName) && !isError && typeof raw === "string") {
      try {
        const value = JSON.parse(raw);
        if (value && value.ok === true && value.data) {
          const { ok, sync, truncated, data } = value;
          const { ref, version, count, snapshot, hasMore, nextCursor, syncing } = data;
          const rows = data.items ?? data.blocks;
          const items = Array.isArray(rows)
            ? rows.map((row) => ({ ref: row?.ref, title: row?.title, pending: row?.pending, state: row?.state }))
            : undefined;
          return JSON.stringify({
            ok,
            sync,
            truncated,
            data: { ref, version, count, snapshot, hasMore, nextCursor, syncing, truncated: data.truncated, items },
          });
        }
      } catch {}
    }
    if (toolName.startsWith("mcp__pol__") || toolName === "codemode") {
      return isError ? "Tool failed" : "Result retained in Pi";
    }
    return clipProgress(raw);
  };
  const postProgress = async (payload) => {
    if (!GATE_URL || !GATE_TOKEN) return;
    try {
      await fetch(GATE_URL + "/progress", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + GATE_TOKEN },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(1500),
      });
    } catch {}
  };
  pi.on?.("tool_execution_start", async (event) => {
    if (!event || typeof event.toolName !== "string" || event.toolName.startsWith("pol_")) return;
    await postProgress({
      kind: "tool_call",
      callId: typeof event.toolCallId === "string" ? event.toolCallId : undefined,
      tool: event.toolName,
      input: clipProgress(event.args ?? {}),
    });
  });
  pi.on?.("tool_execution_end", async (event) => {
    if (!event || typeof event.toolName !== "string" || event.toolName.startsWith("pol_")) return;
    await postProgress({
      kind: "tool_result",
      callId: typeof event.toolCallId === "string" ? event.toolCallId : undefined,
      tool: event.toolName,
      result: summarizeToolOutput(event.toolName, event.result, event.isError === true),
      isError: event.isError === true,
    });
  });
`;

export const PI_LIVE_INPUT = `
  let queuedSeq;
  pi.on?.("turn_end", async ({ message }) => {
    if (!GATE_URL || !GATE_TOKEN || !pi.sendUserMessage || !["stop", "toolUse"].includes(message?.stopReason)) return;
    try {
      const res = await fetch(GATE_URL + "/inputs", {
        method: "POST",
        headers: { authorization: "Bearer " + GATE_TOKEN },
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) return;
      const { input } = await res.json();
      if (!input || queuedSeq === input.seq) return;
      pi.sendUserMessage(input.prompt, { deliverAs: input.deliverAs, expandPromptTemplates: false });
      queuedSeq = input.seq;
    } catch {}
  });
`;

export const PI_IMAGE_CONTEXT = `
  pi.on?.("context_with_system", ({ messages }, { model }) => {
    if (!model?.input.includes("image")) return;
    const hasImage = m => ["toolResult", "user", "custom"].includes(m.role) &&
      Array.isArray(m.content) && m.content.some(part => part.type === "image");
    const latestImage = messages.findLastIndex(hasImage);
    if (latestImage < 0) return;
    const hasText = m => m.content.some(part => part.type === "text" && part.text.trim());
    const answered = m => m.role === "assistant" &&
      ((m.stopReason === "stop" && hasText(m)) ||
        (m.stopReason === "toolUse" && m.content.some(part => part.type === "toolCall")));
    const last = messages.findLastIndex(answered);
    if (last < 1) return;
    const reply = messages[last];
    const batchStart = index => messages.findLastIndex((m, i) => i < index && answered(m)) + 1;
    let keepFrom = last + 1;
    if (reply.stopReason === "toolUse" && !hasText(reply)) {
      keepFrom = batchStart(last);
    } else if (reply.stopReason === "stop" && latestImage < last && messages.slice(last + 1).some(m => m.role === "user")) {
      const sinceImage = messages.slice(latestImage + 1, last);
      if (!sinceImage.some(m => answered(m) && m.stopReason === "stop")) keepFrom = batchStart(latestImage);
    }
    const references = new Map();
    return { messages: messages.map((m, i) => {
      if (i >= keepFrom || !hasImage(m)) return m;
      const hint = m.role === "toolResult" ? " Read the source again for details." : "";
      const content = m.content.map(part => {
        if (part.type !== "image") return part;
        if (!references.has(part.data)) references.set(part.data, references.size + 1);
        return { type: "text", text: "[Earlier image " + references.get(part.data) + " omitted." + hint + "]" };
      });
      return { ...m, content };
    }) };
  });
`;
