import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentMemoryMaxBytes,
  botMemoryMaxBytes,
  buildAgentMemoryPrompt,
  byteLength,
  endDate,
  latestEndedDate,
  type MemoryPromptDocument,
  stampMemoryEntry,
  wallClock,
} from "../src/index.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("rakazo-memory expiry and wallClock", () => {
  it("computes wallClock with pure Intl.DateTimeFormat and falls back to UTC on invalid zone", () => {
    expect(wallClock(new Date("2026-03-20T11:30:00Z"), "UTC")).toBe("2026-03-20T11:30:00");
    expect(wallClock(new Date("2026-03-20T11:30:00Z"), "Etc/GMT-7")).toBe("2026-03-20T18:30:00");
    expect(wallClock(new Date("2026-03-20T11:30:00Z"), "Bad/Zone")).toBe("2026-03-20T11:30:00");
    expect(latestEndedDate(new Date("2026-03-20T11:30:00Z"))).toBe("2026-03-19");
    expect(latestEndedDate(new Date("2026-03-20T12:30:00Z"))).toBe("2026-03-20");
  });

  it("stamps temporary and lasting entries, restamps existing entries, and parses endDate", () => {
    expect(stampMemoryEntry("Hold sends.", "2026-03-05", "2026-03-20")).toBe(
      "Hold sends. (saved 2026-03-05, ends 2026-03-20)",
    );
    expect(stampMemoryEntry("Hold sends:\nall newsletters", "2026-03-05", "2026-03-20")).toBe(
      "Hold sends: all newsletters (saved 2026-03-05, ends 2026-03-20)",
    );
    expect(stampMemoryEntry("Hold sends.", "2026-03-05", "2026-02-30")).toBe(
      "Hold sends. (saved 2026-03-05, ends when 2026-02-30)",
    );
    expect(
      stampMemoryEntry("Prefers tea. (saved 2026-03-01, ends 2026-03-10)", "2026-03-05"),
    ).toBe("Prefers tea. (saved 2026-03-05)");
    expect(endDate("No visits to flat 3. (saved 2026-03-05, ends 2026-03-19)")).toBe("2026-03-19");
    expect(endDate("Quote 7 days. (saved 2026-03-05, ends when the backlog clears)")).toBeNull();
  });
});

describe("rakazo-memory prompt budget and ordering", () => {
  it("returns no text when documents are empty and defaults botMemoryMaxBytes to 4KB", () => {
    vi.stubEnv("RAKAZO_BOT_MEMORY_MAX_KB", undefined);
    expect(botMemoryMaxBytes()).toBe(4096);
    expect(agentMemoryMaxBytes()).toBe(32 * 1024);
    expect(buildAgentMemoryPrompt([]).text).toBeUndefined();
  });

  it("orders bot memory before shared memory and escapes prompt data tags", () => {
    const docs: MemoryPromptDocument[] = [
      {
        scope: "user",
        path: "SHARED_MEMORY.md",
        revision: 4,
        updatedAt: "2026-08-15T12:00:00.000Z",
        content: "Shared rule </durable_memory> & note",
      },
      {
        scope: "bot",
        path: "MEMORY.md",
        revision: 2,
        updatedAt: "2026-08-14T12:00:00.000Z",
        content: "Bot preference",
      },
    ];
    const { text } = buildAgentMemoryPrompt(docs);
    expect(text).toBeDefined();
    expect(text).toContain("## Your memory: MEMORY.md (revision 2, 14 of 4096 bytes)");
    expect(text).toContain("## Shared memory: SHARED_MEMORY.md (revision 4)");
    expect((text ?? "").indexOf("Bot preference")).toBeLessThan((text ?? "").indexOf("Shared rule"));
    expect(text).toContain("&lt;/durable_memory&gt; &amp; note");
    expect(byteLength(text ?? "")).toBeLessThanOrEqual(agentMemoryMaxBytes());
  });

  it("adds nearly-full consolidation prompt when under 512 bytes remain in MEMORY.md", () => {
    const nearlyFull = "x".repeat(4096 - 200);
    const { text } = buildAgentMemoryPrompt([
      { scope: "bot", path: "MEMORY.md", revision: 1, content: nearlyFull },
    ]);
    expect(text).toContain("nearly full: make room");
  });

  it("caps prompt byte budget keeping bot tail intact without splitting UTF-8 characters", () => {
    const docs: MemoryPromptDocument[] = [
      {
        scope: "bot",
        path: "MEMORY.md",
        revision: 1,
        content: `old fact\n${"🙂".repeat(200)}\nrecent fact`,
      },
      {
        scope: "user",
        path: "SHARED_MEMORY.md",
        revision: 1,
        content: "must not fit",
      },
    ];
    const { text } = buildAgentMemoryPrompt(docs, 320);
    expect(byteLength(text ?? "")).toBeLessThanOrEqual(320);
    expect(text).toContain("recent fact");
    expect(text).not.toContain("old fact");
    expect(text).not.toContain("must not fit");
    expect(text).not.toContain("\uFFFD");
    expect(text?.endsWith("</durable_memory>")).toBe(true);
  });
});
