import type { AgentViewSnapshot, PolTurnEntry } from "@pol/contract/svc/demos";
import { expect, test } from "vitest";
import { mergeRemoteViewSnapshot } from "../src/remote.ts";
import { createTurnStore } from "../src/turn-store.ts";

const ENTRY_COUNT = 200;
const FRAME_COUNT = 100;
const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const JOB_ID = "ag_bench_projection_200";
const BASE_NOW = 1_700_000_000_000;

function buildSeedEntries(count: number): readonly PolTurnEntry[] {
  const entries: PolTurnEntry[] = [];
  for (let entryId = 1; entryId <= count; entryId++) {
    const at = BASE_NOW + entryId * 1_000;
    const pos = (entryId - 1) % 4;
    if (pos === 0) {
      entries.push({
        entryId,
        kind: "user",
        at,
        text: `Question round ${Math.ceil(entryId / 4)}: compare findings.`,
        data: JSON.stringify({ inChat: true }),
      });
    } else if (pos === 1) {
      entries.push({
        entryId,
        kind: "tool_call",
        at,
        callId: `call_${entryId}`,
        tool: "web_search",
        data: JSON.stringify({ query: `zuzalu research round ${entryId}` }),
      });
    } else if (pos === 2) {
      entries.push({
        entryId,
        kind: "tool_result",
        at,
        callId: `call_${entryId - 1}`,
        tool: "web_search",
        data: JSON.stringify({
          citations: [
            {
              url: `https://example.org/round-${entryId}`,
              title: `Round ${entryId} Notes`,
              snippet: `Summary evidence collected in step ${entryId}.`,
            },
          ],
        }),
      });
    } else if (entryId < count) {
      entries.push({
        entryId,
        kind: "assistant",
        at,
        mode: "final",
        text: `Completed synthesis for round ${entryId / 4}.`,
      });
    } else {
      entries.push({
        entryId,
        kind: "status",
        at,
        mode: "plan",
        data: JSON.stringify({
          steps: [
            { title: "Collect references", status: "done" },
            { title: "Stream final answer", status: "in_progress" },
          ],
        }),
      });
    }
  }
  return entries;
}

test("incremental turn store: 100 live frames over 200 committed PolTurnEntry items causes 0 committedTurns reallocations", () => {
  const entries = buildSeedEntries(ENTRY_COUNT);
  expect(entries).toHaveLength(ENTRY_COUNT);

  const plan = [
    { title: "Collect references", status: "done" as const },
    { title: "Stream final answer", status: "in_progress" as const },
  ];
  const store = createTurnStore();
  const initialView: AgentViewSnapshot = {
    job: JOB_ID,
    conversationId: 7,
    revision: ENTRY_COUNT,
    meta: {
      state: "running",
      owner: OWNER,
      bot: "demos",
      role: "general",
      ask: "Question round 1: compare findings.",
      steps: 50,
      tokens: 24_000,
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW + ENTRY_COUNT * 1_000,
    },
    entries: [...entries],
    hasMoreBefore: false,
    plan,
    live: { phase: "thinking" },
  };
  const initialDetail = mergeRemoteViewSnapshot({
    jobId: JOB_ID,
    view: initialView,
    cityDid: CITY,
    now: BASE_NOW + ENTRY_COUNT * 1_000,
    replaceEntries: true,
  });
  const seeded = store.applyView({
    job: JOB_ID,
    view: initialView,
    candidate: initialDetail,
    replaceEntries: true,
    immediateLive: true,
  });
  const baselineCommitted = seeded.committedTurns;
  expect(baselineCommitted).toHaveLength(99);

  let settledPrefix = "";
  let prevStreamingLen = 0;
  let committedArrayReallocations = 0;
  let totalProjectionMs = 0;
  let liveStreamKey: string | undefined;

  for (let frame = 1; frame <= FRAME_COUNT; frame++) {
    settledPrefix = settledPrefix ? `${settledPrefix}\n\nParagraph ${frame}.` : `Paragraph ${frame}.`;
    const liveText = `${settledPrefix}\n\ntoken_${frame}`;
    const view: AgentViewSnapshot = {
      job: JOB_ID,
      conversationId: 7,
      revision: ENTRY_COUNT + frame,
      meta: {
        ...initialView.meta,
        tokens: 24_000 + frame,
        updatedAt: BASE_NOW + (ENTRY_COUNT + frame) * 1_000,
      },
      entries: [],
      hasMoreBefore: false,
      plan,
      live: { phase: "streaming", text: liveText },
    };
    const started = performance.now();
    const candidate = mergeRemoteViewSnapshot({
      jobId: JOB_ID,
      view,
      existing: initialDetail,
      committedEntries: store.getCommitted(JOB_ID)?.entries,
      cityDid: CITY,
      now: BASE_NOW + (ENTRY_COUNT + frame) * 1_000,
    });
    const res = store.applyView({
      job: JOB_ID,
      view,
      candidate,
      existing: initialDetail,
      immediateLive: true,
    });
    totalProjectionMs += performance.now() - started;

    if (res.committedTurns !== baselineCommitted) committedArrayReallocations += 1;
    expect(res.committedChanged).toBe(false);
    expect(res.coarseChanged).toBe(false);
    const liveTurn = res.live.liveTurn;
    expect(liveTurn?.kind).toBe("assistant");
    if (liveTurn) {
      if (liveStreamKey === undefined) liveStreamKey = liveTurn.id;
      expect(liveTurn.id).toBe(liveStreamKey);
      expect(liveTurn.streaming).toBe(true);
      expect(liveTurn.text).toContain(`Paragraph ${frame}.`);
      expect(liveTurn.text).not.toContain(`token_${frame}`);
      expect(liveTurn.text.length).toBeGreaterThan(prevStreamingLen);
      prevStreamingLen = liveTurn.text.length;
    }
  }

  const finalView: AgentViewSnapshot = {
    ...initialView,
    revision: ENTRY_COUNT + FRAME_COUNT + 1,
    meta: { ...initialView.meta, state: "done", text: settledPrefix },
    entries: [
      {
        entryId: ENTRY_COUNT + 1,
        kind: "assistant",
        at: BASE_NOW + (ENTRY_COUNT + FRAME_COUNT + 1) * 1_000,
        mode: "final",
        text: settledPrefix,
      },
    ],
  };
  const finalCandidate = mergeRemoteViewSnapshot({
    jobId: JOB_ID,
    view: finalView,
    existing: initialDetail,
    cityDid: CITY,
    now: BASE_NOW + (ENTRY_COUNT + FRAME_COUNT + 1) * 1_000,
  });
  const settled = store.applyView({
    job: JOB_ID,
    view: finalView,
    candidate: finalCandidate,
    existing: initialDetail,
    immediateLive: true,
  });
  expect(settled.committedTurns.at(-1)?.id).toBe(liveStreamKey);

  const metrics = {
    entries: ENTRY_COUNT,
    frames: FRAME_COUNT,
    committedArrayReallocations,
    totalProjectionMs: Number(totalProjectionMs.toFixed(2)),
  };
  console.log(JSON.stringify({ bench: "demos:turn-projection", ...metrics }));

  expect(committedArrayReallocations).toBe(0);
  expect(Number.isFinite(metrics.totalProjectionMs) && metrics.totalProjectionMs >= 0).toBe(true);
});
