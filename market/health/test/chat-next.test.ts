import { describe, expect, it } from "vitest";
import { basePrompt, hideNext, historyOf, runTurn, splitNext } from "../src/client/chat/chat-flow.ts";
import type { CallRequest, Receipt, Turn } from "../src/client/lib/ai/call.ts";
import type { ToolDb } from "../src/client/lib/ai/tools.ts";

const NOW = Date.UTC(2026, 11, 10, 4);
const OK: Receipt = { id: "rcpt-1", ok: true, checks: [] };
const turn = (o: Partial<Turn>): Turn => ({ content: "", reasoning: "", toolCalls: [], finish: "stop", ...o });
const db: ToolDb = {
  searchMetrics: async () => [],
  aiFindMetrics: async () => [],
  aiObservations: async () => [],
  aiSearchReports: async () => [],
  aiReadReport: async () => null,
  aiListReports: async () => [],
  roomSeries: async () => [],
  libSearch: async () => [],
  libUsable: async () => false,
  libRead: async () => null,
};
const BODY = "Your uric acid is high once.\n\nWant me to go through uric acid and lipids in detail?";
const NEXT = "Explain the uric acid and lipid points in more detail.";

describe("the suggested next message", () => {
  it("is asked for in the prompt as the person's own next message, outside any length limit", () => {
    const p = basePrompt("en");
    expect(p).toContain("<<next: …>>");
    expect(p).toContain("in their own voice");
    expect(p).toContain("does not count toward any length limit");
  });

  it("comes off the end of the answer and is kept on its own, never in the text", () => {
    expect(splitNext(`${BODY}\n<<next: ${NEXT}>>`)).toEqual({ text: BODY, next: NEXT });
    expect(splitNext(`${BODY}\n\n  <<next:${NEXT}>>  `)).toEqual({ text: BODY, next: NEXT });
    expect(splitNext(BODY)).toEqual({ text: BODY, next: null });
    for (const head of ["<<Next:", "<< next :", "<<next\uff1a"])
      expect(splitNext(`${BODY}\n${head} ${NEXT}>>`)).toEqual({ text: BODY, next: NEXT });
    expect(splitNext(`${BODY}\n<<next: ${NEXT}>>.`)).toEqual({ text: BODY, next: NEXT });
  });

  it("counts Chinese characters and Latin words together", () => {
    const mixed = `${"\u8840".repeat(24)} HDL LDL TG`;
    expect(splitNext(`${BODY}\n<<next: ${mixed}>>`).next).toBe(mixed);
    expect(splitNext(`${BODY}\n<<next: ${"\u8840".repeat(28)} HDL LDL TG>>`).next).toBeNull();
  });

  it("is dropped, never shortened or shown, when it is too long, holds cite ids, or is cut off", () => {
    const long = Array.from({ length: 31 }, () => "word").join(" ");
    expect(splitNext(`${BODY}\n<<next: ${long}>>`)).toEqual({ text: BODY, next: null });
    expect(splitNext(`${BODY}\n<<next: Explain [r3] again.>>`)).toEqual({ text: BODY, next: null });
    expect(splitNext(`${BODY}\n<<next: ${"尿".repeat(31)}>>`)).toEqual({ text: BODY, next: null });
    expect(splitNext(`${BODY}\n<<next: ${"尿".repeat(30)}。>>`).next).toBe(`${"尿".repeat(30)}。`);
    expect(splitNext(`${BODY}\n<<next: Explain more`)).toEqual({ text: BODY, next: null });
    expect(splitNext(`Start.\n<<next: ${NEXT}>>\nMore text.`)).toEqual({ text: "Start.\nMore text.", next: null });
  });

  it("never shows while the answer streams, wherever the stream is cut", () => {
    const full = `${BODY}\n<<next: ${NEXT}>>`;
    for (let n = 0; n <= full.length; n++) {
      const seen = hideNext(full.slice(0, n));
      expect(seen).not.toContain("<");
      expect(seen).not.toContain("next:");
      expect(BODY.startsWith(seen.trimEnd()) || seen.trimEnd().startsWith(BODY)).toBe(true);
    }
    expect(hideNext("a < b")).toBe("a < b");
  });

  it("a finished answer keeps it as a block that never goes back to the model; a stopped one has none", async () => {
    const streamed: string[] = [];
    const content = `${BODY}\n<<next: ${NEXT}>>`;
    const ai = {
      call: async (_: CallRequest, o?: { onDelta?: (x: { kind: "text" | "reasoning"; text: string }) => void }) => {
        for (let i = 0; i < content.length; i += 3) o?.onDelta?.({ kind: "text", text: content.slice(i, i + 3) });
        return { turn: turn({ content }), receipt: OK };
      },
    };
    const blocks = await runTurn({ ai, db, now: () => NOW }, [], "q", (l) => streamed.push(l.streaming));
    expect(blocks.find((b) => b.type === "text")).toEqual({ type: "text", text: BODY });
    expect(blocks.find((b) => b.type === "next")).toEqual({ type: "next", text: NEXT });
    expect(streamed.some((x) => x.startsWith("Your uric acid"))).toBe(true);
    for (const x of streamed) expect(x).not.toMatch(/<<|next:/);
    expect(JSON.stringify(historyOf([{ role: "assistant", blocks }]))).not.toContain(NEXT);
    const ctl = new AbortController();
    ctl.abort();
    const stopped = await runTurn({ ai, db, now: () => NOW }, [], "q", () => {}, ctl.signal);
    expect(stopped.some((b) => b.type === "next")).toBe(false);
  });
});

describe("attached data", () => {
  it("stays with the question for the model on later turns, while the question text stays short", () => {
    const data = '<sleep range="2026-03-01..2026-03-30" source="oura" kind="total">\n| Metric | Value | Nights | Note |\n</sleep>';
    const past = historyOf([
      {
        role: "user",
        blocks: [
          { type: "text", text: "Explain the sleep data for this period." },
          { type: "data", label: "Sleep summary · 30 days", text: data },
        ],
      },
      { role: "assistant", blocks: [{ type: "text", text: "Your sleep looks steady." }] },
    ]);
    expect(past[0]).toEqual({ role: "user", content: `Explain the sleep data for this period.\n\n${data}` });
    expect(past[1]).toEqual({ role: "assistant", content: "Your sleep looks steady." });
  });
});
