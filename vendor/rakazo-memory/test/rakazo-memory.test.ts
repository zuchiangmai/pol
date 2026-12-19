import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentMemoryMaxBytes,
  appendMemoryFact,
  botMemoryMaxBytes,
  buildAgentMemoryPrompt,
  byteLength,
  droppedQuotes,
  editMemory,
  endDate,
  escapePromptData,
  INBOUND_PAYLOAD_TAG,
  latestEndedDate,
  MEMORY_INDEX_PATH,
  type MemoryOperation,
  type MemoryPromptDocument,
  readMemoryArchiveEntries,
  runRecallQuery,
  splitEndedEntries,
  stampMemoryEntry,
  truncateUtf8,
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

  it("stamps temporary and lasting entries, restamps existing entries, and splits ended entries", () => {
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

    const content = [
      "Plumbing goes to Flowright. (saved 2026-03-01)",
      "No visits to flat 3. (saved 2026-03-05, ends 2026-03-19)",
      "No calls before 10. (saved 2026-03-05, ends 2026-03-20)",
      "Quote 7 days. (saved 2026-03-05, ends when the backlog clears)",
    ].join("\n");
    const split = splitEndedEntries(content, "2026-03-20");
    expect(split.ended).toEqual(["No visits to flat 3. (saved 2026-03-05, ends 2026-03-19)"]);
    expect(split.current).toContain("No calls before 10.");
    expect(split.current).not.toContain("flat 3");
  });
});

describe("rakazo-memory prompt budget and ordering", () => {
  it("returns no text when documents are empty", () => {
    const empty = buildAgentMemoryPrompt([]);
    expect(empty.text).toBeUndefined();
    expect(empty.plan.usedBytes).toBe(0);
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
        path: MEMORY_INDEX_PATH,
        revision: 2,
        updatedAt: "2026-08-14T12:00:00.000Z",
        content: "Bot preference",
      },
    ];
    const { text, plan } = buildAgentMemoryPrompt(docs);
    expect(text).toBeDefined();
    expect(text).toContain("## Your memory: MEMORY.md (revision 2, 14 of 4096 bytes)");
    expect(text).toContain("## Shared memory: SHARED_MEMORY.md (revision 4)");
    expect((text ?? "").indexOf("Bot preference")).toBeLessThan((text ?? "").indexOf("Shared rule"));
    expect(text).toContain("&lt;/durable_memory&gt; &amp; note");
    expect(plan.usedBytes).toBeLessThanOrEqual(agentMemoryMaxBytes());
  });

  it("adds nearly-full consolidation prompt when under 512 bytes remain in MEMORY.md", () => {
    const nearlyFull = "x".repeat(4096 - 200);
    const { text } = buildAgentMemoryPrompt([
      { scope: "bot", path: MEMORY_INDEX_PATH, revision: 1, content: nearlyFull },
    ]);
    expect(text).toContain("nearly full: make room");
  });

  it("caps prompt byte budget keeping bot tail intact without splitting UTF-8 characters", () => {
    const docs: MemoryPromptDocument[] = [
      {
        scope: "bot",
        path: MEMORY_INDEX_PATH,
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
    expect(truncateUtf8("🙂🙂", 5, "end")).toBe("🙂");
  });
});

describe("rakazo-memory editMemory 4KB guard and archive search", () => {
  it("applies atomic edits, dedupes saved dates, and rejects >4KB growth", () => {
    const initial = "# Memory\n- Lives in London. (saved 2026-03-01)\n";
    expect(appendMemoryFact(initial, "- Lives in London. (saved 2026-03-09)")).toBe(initial);
    const operations: MemoryOperation[] = [
      { action: "add", content: "- Lives in London. (saved 2026-03-09)" },
      { action: "add", content: "- Works at ZuChiangMai." },
    ];
    expect(editMemory(initial, operations)).toEqual({
      content: `${initial}- Works at ZuChiangMai.\n`,
      alreadySaved: ["- Lives in London."],
    });

    const rollback = editMemory(initial, [
      { action: "add", content: "New note." },
      { action: "remove", old_text: "Missing entry" },
    ]);
    expect(rollback).toMatchObject({
      error: expect.stringMatching(/^Operation 2: .*Nothing was saved\./),
    });

    vi.stubEnv("RAKAZO_BOT_MEMORY_MAX_KB", undefined);
    expect(botMemoryMaxBytes()).toBe(4096);
    const oversized = editMemory("", [{ action: "add", content: "a".repeat(5 * 1024) }]);
    expect(oversized).toMatchObject({
      error: expect.stringContaining("over the 4096-byte limit"),
    });

    expect(
      editMemory(
        "- Alert <api> & <db>\n",
        [{ action: "replace", old_text: "&lt;api&gt;", content: "- Alert &lt;web&gt;" }],
      ),
    ).toEqual({ content: "- Alert <web>\n" });

    expect(droppedQuotes('Approved "Hello world".\n', "Other line.\n")).toEqual(['"Hello world"']);
  });

  it("retrieves English and unspaced CJK archive entries up to 8KB", () => {
    expect(readMemoryArchiveEntries([])).toEqual({
      content: "",
      note: "The memory archive is empty.",
    });

    const botArchive = [
      "# Archive",
      "",
      "## Q3 Customs",
      "2026-07-01 to 2026-09-30: temporary broker Vega Freight Iberia under VF-2026-Q3.",
      "Q3临时报关行是织女星货运，合同号VF-2026-Q3。",
      "2026-08-05: port pass at Algeciras ended 2026-09-15.",
    ].join("\n");

    const all = readMemoryArchiveEntries([
      { scope: "bot", content: botArchive },
      { scope: "user", content: "Shared old rule." },
    ]);
    expect(all.note).toBe("These entries are archived/ended and no longer active.");
    expect(all.content).toContain("## Your archive");
    expect(all.content).toContain("## Shared archive\nShared old rule.");

    const enMatch = readMemoryArchiveEntries(
      [{ scope: "bot", content: botArchive }],
      "customs VF-2026-Q3",
    );
    expect(enMatch.content).toContain("Vega Freight Iberia");
    expect(enMatch.content).not.toContain("Algeciras");

    const zhMatch = readMemoryArchiveEntries(
      [{ scope: "bot", content: botArchive }],
      "上季度的报关行",
    );
    expect(zhMatch.content).toContain("织女星货运");

    const noMatch = readMemoryArchiveEntries(
      [{ scope: "bot", content: botArchive }],
      "missing-topic",
    );
    expect(noMatch).toEqual({
      content: "",
      note: "No archived entries matched that query. Call read_memory_archive without a query to read the archive.",
    });
  });
});

describe("rakazo-memory runRecallQuery", () => {
  it("strips routine wrapper headers and ids from webhook and peer wakes", () => {
    const wrapped = [
      "[Routine: Triage]",
      `<${INBOUND_PAYLOAD_TAG}>`,
      escapePromptData(
        JSON.stringify({
          id: "evt_123",
          messageId: "m_1",
          from: "Ada <ada@example.com>",
          subject: "Invoice <Q3>",
        }),
      ),
      `</${INBOUND_PAYLOAD_TAG}>`,
    ].join("\n");

    expect(runRecallQuery({ trigger: "webhook", taskPrompt: wrapped })).toBe(
      "from: Ada <ada@example.com>\nsubject: Invoice <Q3>",
    );
    expect(
      runRecallQuery({
        trigger: "bot_message",
        taskPrompt: "[Routine]",
        peerMessageText: "  Launch moved to Friday.  ",
      }),
    ).toBe("Launch moved to Friday.");
    expect(runRecallQuery({ trigger: "user", taskPrompt: wrapped })).toBe(wrapped);
  });
});
