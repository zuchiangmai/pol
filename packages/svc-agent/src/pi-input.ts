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
    const answered = m => m.role === "assistant" && m.model === model.id &&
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
