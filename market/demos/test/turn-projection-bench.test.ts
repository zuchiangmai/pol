import { expect, test } from "vitest";
import type { DemosEventItem, DemosTaskDetail } from "../src/model.ts";
import { mergeRemoteTaskSnapshot } from "../src/remote.ts";
import { projectHomeTurns } from "../src/turns.ts";

const EVENT_COUNT = 200;
const FRAME_COUNT = 100;
const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const JOB_ID = "ag_bench_projection_200";
const BASE_NOW = 1_700_000_000_000;

function buildSeedEvents(count: number): readonly DemosEventItem[] {
  const events: DemosEventItem[] = [];
  for (let seq = 1; seq <= count; seq++) {
    const at = BASE_NOW + seq * 1_000;
    const pos = (seq - 1) % 4;
    if (pos === 0) {
      events.push({
        seq,
        kind: "user",
        at,
        data: JSON.stringify({ text: `Question round ${Math.ceil(seq / 4)}: compare findings.` }),
      });
    } else if (pos === 1) {
      events.push({
        seq,
        kind: "tool_call",
        at,
        data: JSON.stringify({
          callId: `call_${seq}`,
          tool: "web_search",
          input: { query: `zuzalu research round ${seq}` },
        }),
      });
    } else if (pos === 2) {
      events.push({
        seq,
        kind: "tool_result",
        at,
        data: JSON.stringify({
          callId: `call_${seq - 1}`,
          tool: "web_search",
          result: {
            results: [
              {
                url: `https://example.org/round-${seq}`,
                title: `Round ${seq} Notes`,
                snippet: `Summary evidence collected in step ${seq}.`,
              },
            ],
          },
        }),
      });
    } else if (seq < count) {
      events.push({
        seq,
        kind: "assistant",
        at,
        data: JSON.stringify({ text: `Completed synthesis for round ${seq / 4}.` }),
      });
    } else {
      events.push({
        seq,
        kind: "plan",
        at,
        data: JSON.stringify({
          steps: [
            { title: "Collect references", status: "done" },
            { title: "Stream final answer", status: "in_progress" },
          ],
        }),
      });
    }
  }
  return events;
}

test("trunk baseline: 100 draftText mergeRemoteTaskSnapshot + projectHomeTurns frames on a 200-event task", () => {
  const events = buildSeedEvents(EVENT_COUNT);
  expect(events).toHaveLength(EVENT_COUNT);

  let detail: DemosTaskDetail = {
    job: JOB_ID,
    bot: "demos",
    owner: OWNER,
    scope: "self",
    role: "general",
    state: "running",
    ask: "Question round 1: compare findings.",
    steps: 50,
    tokens: 24_000,
    plan: [
      { title: "Collect references", status: "done" },
      { title: "Stream final answer", status: "in_progress" },
    ],
    checkpoints: [],
    deliverables: [],
    events,
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW + EVENT_COUNT * 1_000,
  };

  let settledPrefix = "";
  let prevStreamingLen = 0;
  let totalProjectionMs = 0;
  let lastTurnCount = 0;

  for (let frame = 1; frame <= FRAME_COUNT; frame++) {
    settledPrefix = settledPrefix ? `${settledPrefix}\n\nParagraph ${frame}.` : `Paragraph ${frame}.`;
    const draftText = `${settledPrefix}\n\ntoken_${frame}`;
    const started = performance.now();
    detail = mergeRemoteTaskSnapshot({
      jobId: JOB_ID,
      remote: {
        job: JOB_ID,
        owner: OWNER,
        bot: "demos",
        role: "general",
        state: "running",
        steps: 50,
        tokens: 24_000 + frame,
        draftText,
        plan: detail.plan,
        events: [],
      },
      existing: detail,
      cityDid: CITY,
      now: BASE_NOW + (EVENT_COUNT + frame) * 1_000,
      appendEvents: true,
    });
    const turns = projectHomeTurns(detail);
    totalProjectionMs += performance.now() - started;

    lastTurnCount = turns.length;
    expect(detail.draftText).toBe(draftText);
    const streamingTurn = turns.at(-1);
    expect(streamingTurn?.kind).toBe("assistant");
    if (streamingTurn?.kind === "assistant") {
      expect(streamingTurn.streaming).toBe(true);
      expect(streamingTurn.text).toContain(`Paragraph ${frame}.`);
      expect(streamingTurn.text.length).toBeGreaterThan(prevStreamingLen);
      prevStreamingLen = streamingTurn.text.length;
    }
  }

  const metrics = {
    events: detail.events.length,
    frames: FRAME_COUNT,
    totalProjectionMs: Number(totalProjectionMs.toFixed(2)),
  };
  console.log(JSON.stringify({ bench: "demos:turn-projection", ...metrics }));

  expect(metrics.events).toBe(EVENT_COUNT);
  expect(metrics.frames).toBe(FRAME_COUNT);
  expect(lastTurnCount).toBe(100);
  expect(Number.isFinite(metrics.totalProjectionMs) && metrics.totalProjectionMs >= 0).toBe(true);
});
