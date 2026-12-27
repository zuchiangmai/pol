import { expect, test } from "vitest";
import { mergeRemoteThreadSnapshot, messagesToTurnEntries, type RemoteThreadSnapshot, type WireMessageLike } from "../src/remote.ts";
import { createTurnStore } from "../src/turn-store.ts";
import { makeWireMessage } from "./test-entries.ts";

const ENTRY_COUNT = 200;
const FRAME_COUNT = 100;
const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const JOB_ID = "ag_bench_projection_200";
const BASE_NOW = 1_700_000_000_000;

function buildSeedMessages(count: number): readonly WireMessageLike[] {
  const messages: WireMessageLike[] = [];
  for (let seq = 1; seq <= count; seq++) {
    const at = BASE_NOW + seq * 1_000;
    const pos = (seq - 1) % 4;
    if (pos === 0) {
      messages.push(
        makeWireMessage({
          threadId: JOB_ID,
          seq,
          role: "user",
          at,
          blocks: [{ kind: "text", text: `Question round ${Math.ceil(seq / 4)}: compare findings.` }],
        }),
      );
    } else if (pos === 1) {
      messages.push(
        makeWireMessage({
          threadId: JOB_ID,
          seq,
          role: "bot",
          at,
          blocks: [{ kind: "tool", callId: `call_${seq}`, tool: "web_search", status: "done", summary: `zuzalu research round ${seq}` }],
        }),
      );
    } else if (pos === 2) {
      messages.push(
        makeWireMessage({
          threadId: JOB_ID,
          seq,
          role: "bot",
          at,
          blocks: [
            {
              kind: "tool",
              callId: `call_result_${seq}`,
              tool: "web_search",
              status: "done",
              detail: `Summary evidence collected in step ${seq}.`,
            },
          ],
        }),
      );
    } else if (seq < count) {
      messages.push(
        makeWireMessage({
          threadId: JOB_ID,
          seq,
          role: "bot",
          at,
          blocks: [{ kind: "text", text: `Completed synthesis for round ${seq / 4}.` }],
        }),
      );
    } else {
      messages.push(
        makeWireMessage({
          threadId: JOB_ID,
          seq,
          role: "bot",
          at,
          blocks: [{ kind: "tool", callId: `plan_${seq}`, tool: "plan", status: "running", summary: "Stream final answer" }],
        }),
      );
    }
  }
  return messages;
}

test("incremental turn store: 100 live frames over 200 committed wire messages causes 0 committedTurns reallocations", () => {
  const messages = buildSeedMessages(ENTRY_COUNT);
  expect(messages).toHaveLength(ENTRY_COUNT);
  const initialEntries = messagesToTurnEntries(messages);
  expect(initialEntries).toHaveLength(ENTRY_COUNT);

  const store = createTurnStore();
  const initialSnapshot: RemoteThreadSnapshot = {
    thread: {
      threadId: JOB_ID,
      botId: "demos",
      ownerDid: OWNER,
      title: "Question round 1: compare findings.",
      state: "running",
      tokens: 24_000,
      artifactCount: 0,
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW + ENTRY_COUNT * 1_000,
    },
    messages,
    cursor: ENTRY_COUNT,
    hasMoreBefore: false,
    queued: [],
    live: { phase: "thinking" },
  };
  const initialDetail = mergeRemoteThreadSnapshot({
    jobId: JOB_ID,
    snapshot: initialSnapshot,
    cityDid: CITY,
    now: BASE_NOW + ENTRY_COUNT * 1_000,
    replaceEntries: true,
  });
  const seeded = store.applyView({
    job: JOB_ID,
    view: {
      revision: initialDetail.revision ?? 0,
      entries: initialEntries,
      hasMoreBefore: initialSnapshot.hasMoreBefore,
      live: initialSnapshot.live,
      queued: initialSnapshot.queued,
    },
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
    const snapshot: RemoteThreadSnapshot = {
      thread: {
        ...initialSnapshot.thread,
        tokens: 24_000 + frame,
        updatedAt: BASE_NOW + (ENTRY_COUNT + frame) * 1_000,
      },
      messages: [],
      cursor: ENTRY_COUNT + frame,
      hasMoreBefore: false,
      queued: [],
      live: { phase: "streaming", text: liveText },
    };
    const started = performance.now();
    const candidate = mergeRemoteThreadSnapshot({
      jobId: JOB_ID,
      snapshot,
      existing: initialDetail,
      committedEntries: store.getCommitted(JOB_ID)?.entries,
      cityDid: CITY,
      now: BASE_NOW + (ENTRY_COUNT + frame) * 1_000,
    });
    const res = store.applyView({
      job: JOB_ID,
      view: {
        revision: candidate.revision ?? 0,
        entries: [],
        hasMoreBefore: snapshot.hasMoreBefore,
        live: snapshot.live,
        queued: snapshot.queued,
      },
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

  const finalMessage = makeWireMessage({
    threadId: JOB_ID,
    seq: ENTRY_COUNT + 1,
    role: "bot",
    at: BASE_NOW + (ENTRY_COUNT + FRAME_COUNT + 1) * 1_000,
    blocks: [{ kind: "text", text: settledPrefix }],
  });
  const finalSnapshot: RemoteThreadSnapshot = {
    thread: {
      ...initialSnapshot.thread,
      state: "idle",
      updatedAt: BASE_NOW + (ENTRY_COUNT + FRAME_COUNT + 1) * 1_000,
    },
    messages: [finalMessage],
    cursor: ENTRY_COUNT + FRAME_COUNT + 1,
    hasMoreBefore: false,
    queued: [],
  };
  const finalCandidate = mergeRemoteThreadSnapshot({
    jobId: JOB_ID,
    snapshot: finalSnapshot,
    existing: initialDetail,
    cityDid: CITY,
    now: BASE_NOW + (ENTRY_COUNT + FRAME_COUNT + 1) * 1_000,
  });
  const settled = store.applyView({
    job: JOB_ID,
    view: {
      revision: finalCandidate.revision ?? 0,
      entries: messagesToTurnEntries(finalSnapshot.messages),
      hasMoreBefore: finalSnapshot.hasMoreBefore,
      queued: finalSnapshot.queued,
    },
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
