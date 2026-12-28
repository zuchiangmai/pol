import type { DemosThreadState } from "@pol/contract/svc/demos";
import { expect, test, vi } from "vitest";
import type { DemosCtx } from "../src/bus.ts";
import type { RemoteThreadSubscribeSnapshot, WireMessageLike } from "../src/remote.ts";
import { taskSubscriptions, type WatchFrame } from "../src/watch.ts";
import { makeWireMessage } from "./test-entries.ts";

const me = "did:zu:me";
const reply = makeWireMessage({
  threadId: "chat",
  seq: 1,
  eventSeq: 1,
  role: "bot",
  at: 1,
  blocks: [{ kind: "text", text: "abc" }],
});

function follow() {
  let send: ((snapshot: RemoteThreadSubscribeSnapshot) => unknown) | undefined;
  let seq = 0;
  let curEventSeq = 0;
  let frameEventSeq = 0;
  const pauses: (() => void)[] = [];
  const seen: string[] = [];

  const frame = (
    fields: Partial<{
      readonly state: DemosThreadState;
      readonly draftText: string;
      readonly messages: readonly WireMessageLike[];
      readonly bumpEvent: boolean;
    }>,
  ): RemoteThreadSubscribeSnapshot => {
    const state = fields.state ?? "running";
    const messages = fields.messages ?? [];
    const maxMsgEvent = messages.reduce((acc, m) => Math.max(acc, Number(m.eventSeq ?? 0)), 0);
    if (maxMsgEvent > frameEventSeq) frameEventSeq = maxMsgEvent;
    else if (fields.bumpEvent) frameEventSeq += 1;
    const events: RemoteThreadSubscribeSnapshot["events"] =
      fields.bumpEvent && messages.length === 0
        ? [{ eventSeq: frameEventSeq, type: "thread.state", threadId: "chat", state, at: frameEventSeq }]
        : [];
    return {
      threadId: "chat",
      state,
      cursor: frameEventSeq,
      messages,
      events,
      thread: {
        threadId: "chat",
        botId: "demos",
        ownerDid: me,
        title: "chat",
        state,
        tokens: 1,
        artifactCount: 0,
        createdAt: 0,
        updatedAt: frameEventSeq,
      },
      ...(fields.draftText !== undefined ? { live: { phase: "streaming", text: fields.draftText } } : {}),
    };
  };

  const subscriptions = taskSubscriptions({
    "svc.demos": {
      call: vi.fn(),
      watch: (_call: string, _input: object, next: typeof send) => {
        send = next;
        return () => {};
      },
    },
    clock: { now: () => 0, zone: () => 0, pause: () => new Promise<void>((resolve) => pauses.push(resolve)) },
    random: { bytes: () => new Uint8Array(1) },
    city: { source: { getSnapshot: () => ({ me, did: "did:zu:city" }) } },
  } as unknown as DemosCtx);
  const finished = subscriptions.follow(
    "chat",
    () => ({ seq, eventSeq: curEventSeq }),
    (watchFrame: WatchFrame) => {
      if (watchFrame.kind === "subscribe") {
        seq = Number(watchFrame.snapshot.messages.at(-1)?.seq ?? seq);
        curEventSeq = Math.max(curEventSeq, Number(watchFrame.snapshot.cursor));
        seen.push(watchFrame.snapshot.live?.text ?? watchFrame.snapshot.state);
      } else {
        seq = Number(watchFrame.snapshot.messages.at(-1)?.seq ?? seq);
        curEventSeq = Math.max(curEventSeq, Number(watchFrame.snapshot.cursor));
        seen.push(watchFrame.snapshot.live?.text ?? watchFrame.snapshot.thread.state);
      }
    },
  );
  return {
    seen,
    finished,
    subscriptions,
    send: async (fields: Parameters<typeof frame>[0]) => {
      send?.(frame(fields));
      await new Promise((resolve) => setTimeout(resolve));
    },
    rest: async () => {
      pauses.shift()?.();
      await new Promise((resolve) => setTimeout(resolve));
    },
  };
}

test("streamed text shows at once, then only its latest version after each short rest", async () => {
  const { seen, send, rest } = follow();
  for (const draftText of ["a", "ab", "abc"]) await send({ draftText });
  expect(seen).toEqual(["a"]);
  await rest();
  expect(seen).toEqual(["a", "abc"]);
  await send({ draftText: "abcd" });
  await rest();
  expect(seen).toEqual(["a", "abc", "abcd"]);
});

test("events and the end of a reply never wait, and held text cannot return after them", async () => {
  const { seen, send, rest, finished } = follow();
  await send({ draftText: "a" });
  await send({ draftText: "ab" });
  await send({ messages: [reply] });
  expect(seen).toEqual(["a", "running"]);
  await rest();
  expect(seen).toEqual(["a", "running"]);
  await send({ state: "idle", bumpEvent: true });
  expect(seen.at(-1)).toBe("idle");
  await expect(finished).resolves.toMatchObject({ kind: "subscribe", snapshot: { state: "idle" } });
});

test("held text is dropped when the conversation is closed", async () => {
  const { seen, send, rest, subscriptions } = follow();
  await send({ draftText: "a" });
  await send({ draftText: "ab" });
  subscriptions.cancel("chat");
  await rest();
  expect(seen).toEqual(["a"]);
});
