import { failure, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { errorMessage } from "../src/bus.ts";
import * as app from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { seedContent } from "./legacy-bot.ts";

const city = "did:zu:city";
const me = "did:zu:coordinator";
const now = 100_000;

async function device(store: Map<string, Map<string, ValueMap>>, starts: string[], disconnect = false) {
  const withDisk: typeof app = {
    ...app,
    apply(ctx) {
      const data: typeof ctx.data = {
        async read(type) {
          return [...(store.get(type) ?? [])].map(([key, value]) => ({ key, value }));
        },
        async write(type, key, value) {
          const rows = store.get(type) ?? new Map<string, ValueMap>();
          rows.set(key, value);
          store.set(type, rows);
        },
        async remove(type, key) {
          store.get(type)?.delete(key);
        },
      };
      app.apply(
        new Proxy(ctx, {
          get(target, key, receiver) {
            if (key === "data") return data;
            const val: unknown = Reflect.get(target, key, receiver);
            return typeof val === "function" ? val.bind(target) : val;
          },
        }),
      );
    },
  };
  const dev = start(withDisk, { city, me, now, roles: ["coordinator"] });
  dev.seed(city, { type: "city/role", key: "coord", to: city, at: now - 1, body: { who: me, kind: "coordinator", ok: true } });
  await seedContent(dev);
  dev.serve("demos", async (call, input): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok", shortTexts: true };
    if (call === "threads-send") {
      starts.push(String(input.requestId));
      if (disconnect) throw new Error("Connection lost after acceptance");
      return { threadId: "job", state: "idle" };
    }
    if (call === "threads-get") {
      return {
        thread: {
          threadId: "job",
          ownerDid: me,
          botId: "content",
          title: "job",
          state: "idle",
          tokens: 1,
          artifactCount: 0,
          createdAt: now,
          updatedAt: now,
        },
        messages: [],
        cursor: 0,
        hasMoreBefore: false,
        queued: [],
      };
    }
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  return dev;
}

test("retry after losing a send response reuses its ID across reload, then a new equal prompt gets a fresh ID", async () => {
  const rows = new Map<string, Map<string, ValueMap>>();
  const starts: string[] = [];
  const request = { ask: "Prepare a recap", bot: "content" };
  const first = await device(rows, starts, true);
  await first.settle();
  const source = { id: "content", name: "Content" };
  expect(await first.model<DemosModel>("demos").commands.saveBot.run({ ...source, replyMode: "messages" })).toMatchObject({ ok: true });
  expect((await first.model<DemosModel>("demos").commands.dispatch.run(request)).ok).toBe(false);
  expect(first.calls.find((item) => item.call === "threads-send")?.input.replyMode).toBe("messages");
  first.dispose();
  const resumed = await device(rows, starts);
  try {
    await resumed.settle();
    const dispatch = resumed.model<DemosModel>("demos").commands.dispatch;
    expect(await resumed.model<DemosModel>("demos").commands.bots.run({})).toMatchObject({
      ok: true,
      data: { bots: expect.arrayContaining([expect.objectContaining({ ...source, replyMode: "messages" })]) },
    });
    expect(await resumed.model<DemosModel>("demos").commands.saveBot.run({ ...source, replyMode: "chat" })).toMatchObject({ ok: true });
    expect(starts).toHaveLength(1);
    expect((await dispatch.run({ ...request, uiLang: "zh-Hans" })).ok).toBe(true);
    expect((await dispatch.run(request)).ok).toBe(true);
    expect(starts).toHaveLength(3);
    expect(starts[0]).toBe(starts[1]);
    expect(starts[1]).not.toBe(starts[2]);
    expect(resumed.calls.filter((item) => item.call === "threads-send").map((item) => item.input.replyMode)).toEqual([
      "messages",
      undefined,
    ]);
  } finally {
    resumed.dispose();
  }
});

test("a local success receipt cannot mask a different request with the same explicit ID", async () => {
  const starts: string[] = [];
  const client = await device(new Map(), starts);
  try {
    await client.settle();
    const dispatch = client.model<DemosModel>("demos").commands.dispatch;
    const args = { ask: "A", bot: "content", idempotencyKey: "1" };
    expect((await dispatch.run(args)).ok).toBe(true);
    expect((await dispatch.run({ ...args, uiLang: "th" })).ok).toBe(true);
    expect(await dispatch.run({ ...args, ask: "B" })).toMatchObject({ ok: false, error: { retryable: false } });
    expect(starts).toEqual(["1"]);
  } finally {
    client.dispose();
  }
});

test("only a known host limit can replace the generic service message", () => {
  const daily = "Your daily assistant limit has been reached. Try again after midnight UTC.";
  const monthly = "Your monthly AI budget is paused. Contact a coordinator to restore access.";
  for (const [call, msg] of [
    ["threads-send", daily],
    ["threads-send", "The estimate exceeds your remaining monthly AI budget. Ask for a smaller part or contact a coordinator."],
    ["threads-send", monthly],
    ["devices-submit", monthly],
    ["routines-run", daily],
  ] as const) {
    expect(errorMessage(failure("full", `demos/${call} answered 429: ${msg}`, "demos", call))).toBe(msg);
  }
  for (const detail of [
    `demos/threads-send answered 429: ${daily} private details`,
    "demos/threads-send answered 429: private response",
    "demos/threads-send answered 503: private response",
  ]) {
    const denied = failure("full", detail, "demos", "threads-send");
    expect(errorMessage(denied)).toBe(denied.message);
  }
});

test.each([
  ["full", 429, "Your daily assistant limit has been reached. Try again after midnight UTC.", false],
  ["busy", 503, "The assistant queue is full. Please try again later.", true],
] as const)("a confirmed %s refusal releases the pending slot before a new message", async (word, status, messageKey, retryable) => {
  const rows = new Map<string, Map<string, ValueMap>>();
  const starts: string[] = [];
  const blocked = await device(rows, starts);
  blocked.serve("demos", async (call, input): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok" };
    if (call === "threads-send") {
      starts.push(String(input.requestId));
      throw failure(word, `demos/threads-send answered ${status}: ${messageKey}`, "demos", "threads-send");
    }
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  await blocked.settle();
  const dispatch = blocked.model<DemosModel>("demos").commands.dispatch;
  expect(await dispatch.run({ ask: "A", bot: "content" })).toMatchObject({ ok: false, error: { messageKey, retryable } });
  expect([...(rows.get("demos/local-receipts")?.values() ?? [])].filter((entry) => entry.operation === "demos.send")).toEqual([]);
  blocked.dispose();
  const restored = await device(rows, starts);
  try {
    await restored.settle();
    expect(starts).toHaveLength(1);
    const newMessage = restored.model<DemosModel>("demos").commands.dispatch;
    expect((await newMessage.run({ ask: "B", bot: "content" })).ok).toBe(true);
    expect(starts).toHaveLength(2);
    expect(starts[0]).not.toBe(starts[1]);
  } finally {
    restored.dispose();
  }
});

test.each([
  ["full", "demos/threads-send answered 429: Your monthly AI budget is paused. Contact a coordinator to restore access."],
  ["busy", "demos/threads-send answered 503: The assistant queue is full. Please try again later."],
] as const)("a later %s refusal cannot erase an earlier request with an uncertain receipt", async (word, detail) => {
  const rows = new Map<string, Map<string, ValueMap>>();
  const starts: string[] = [];
  const request = { ask: "A", bot: "content" };
  const disconnected = await device(rows, starts, true);
  await disconnected.settle();
  await disconnected.model<DemosModel>("demos").commands.dispatch.run(request);
  disconnected.dispose();
  const retry = await device(rows, starts);
  retry.serve("demos", async (call, input): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok" };
    if (call === "threads-send") {
      starts.push(String(input.requestId));
      throw failure(word, detail, "demos", "threads-send");
    }
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  await retry.settle();
  await retry.model<DemosModel>("demos").commands.dispatch.run(request);
  retry.dispose();
  const restored = await device(rows, starts);
  try {
    await restored.settle();
    expect(starts).toHaveLength(2);
    expect((await restored.model<DemosModel>("demos").commands.dispatch.run(request)).ok).toBe(true);
    expect(starts).toHaveLength(3);
    expect(new Set(starts).size).toBe(1);
  } finally {
    restored.dispose();
  }
});
