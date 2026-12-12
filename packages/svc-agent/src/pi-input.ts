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
