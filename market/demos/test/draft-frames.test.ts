import { expect, test, vi } from "vitest";
import type { DemosCtx } from "../src/bus.ts";
import type { RemoteAgentViewPayload } from "../src/remote.ts";
import { taskSubscriptions } from "../src/watch.ts";

const me = "did:zu:me";
let rev = 0;
const frame = (
  fields: Partial<{
    readonly state: string;
    readonly text: string;
    readonly draftText: string;
    readonly entries: RemoteAgentViewPayload["entries"];
  }>,
): RemoteAgentViewPayload => ({
  job: "chat",
  revision: ++rev,
  meta: {
    owner: me,
    bot: "pol",
    role: "general",
    state: fields.state ?? "running",
    steps: 1,
    tokens: 1,
    createdAt: 0,
    updatedAt: 0,
    ...(fields.text !== undefined ? { text: fields.text } : {}),
  },
  entries: fields.entries ?? [],
  hasMoreBefore: false,
  ...(fields.draftText !== undefined ? { live: { phase: "streaming", text: fields.draftText } } : {}),
});
const reply = { entryId: 1, kind: "assistant", at: 1, text: "abc", mode: "final" };

function follow() {
  let send: ((snapshot: RemoteAgentViewPayload) => unknown) | undefined;
  let cursor = 0;
  const pauses: (() => void)[] = [];
  const seen: string[] = [];
  const subscriptions = taskSubscriptions({
    "svc.agent": {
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
    () => cursor,
    (snapshot) => {
      cursor = Number(snapshot.entries.at(-1)?.entryId ?? cursor);
      seen.push(snapshot.live?.text ?? snapshot.meta.state);
    },
  );
  return {
    seen,
    finished,
    subscriptions,
    send: (fields: Parameters<typeof frame>[0]) => send?.(frame(fields)),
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
  await send({ entries: [reply] });
  expect(seen).toEqual(["a", "running"]);
  await rest();
  expect(seen).toEqual(["a", "running"]);
  await send({ state: "done", entries: [{ entryId: 2, kind: "status", at: 2, mode: "done", data: "{}" }] });
  expect(seen.at(-1)).toBe("done");
  await expect(finished).resolves.toMatchObject({ meta: { state: "done" } });
});

test("held text is dropped when the conversation is closed", async () => {
  const { seen, send, rest, subscriptions } = follow();
  await send({ draftText: "a" });
  await send({ draftText: "ab" });
  subscriptions.cancel("chat");
  await rest();
  expect(seen).toEqual(["a"]);
});
