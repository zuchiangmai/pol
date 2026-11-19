// What 助手 hands to its view: the city's events folded from the calendar,
// the reminders and the conversation kept on this device only, and the
// missing capabilities (the city's model, other apps' abilities) failing in
// words that say what they wait for.

import { failure, start } from "@pol/app-kit/testing";
import type { AideApi } from "@pol/app-kit/views/aide";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { assistOf, NO_AI, threadOf } from "../src/assist.ts";
import * as aide from "../src/index.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const apiOn = (device: ReturnType<typeof start>): AideApi => {
  const shown = device.shown();
  expect(shown?.view).toBe("aide");
  return shown?.api as AideApi;
};

/** A device's ctx that already holds `kept`, for a run of the app that reads what an earlier one left. */
const again = (device: ReturnType<typeof start>, kept: Map<string, unknown>) =>
  ({
    ...device.ctx,
    data: {
      read: async (type: string) =>
        [...kept]
          .filter(([path]) => path.startsWith(`${type}\u0000`))
          .map(([path, value]) => ({ key: path.slice(type.length + 1), value })),
      write: async (type: string, key: string, value: unknown) => void kept.set(`${type}\u0000${key}`, value),
      remove: async () => {},
    },
    effect: (fn: () => () => void) => fn,
  }) as never;

test("the view is given the city's events, in V0.2's words, and hears when they change", async () => {
  const device = start(aide, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "夜谈", start: NOW + 7 * HOUR, end: NOW + 8 * HOUR, place: "大厅", about: "" },
  });
  device.seed("did:zu:bob", { type: "ev/join", key: "did:zu:ada~talk", to: CITY, body: {} });
  const api = apiOn(device);
  await settle();
  expect(api.events()).toEqual([
    {
      id: "did:zu:ada~talk",
      title: "夜谈",
      start: NOW + 7 * HOUR,
      end: NOW + 8 * HOUR,
      place: "大厅",
      host: "did:zu:ada",
      state: "",
      review: "ok",
      polis: CITY,
      going: ["did:zu:bob"],
      seen: [],
    },
  ]);
  let heard = 0;
  api.subscribe(() => heard++);
  device.seed("did:zu:mallory", {
    type: "ev/event",
    key: "fake",
    to: CITY,
    body: { title: "未审", start: NOW + HOUR, end: NOW + 2 * HOUR, place: "", about: "" },
  });
  // The records change behind the app: the device tells its watchers.
  device.online(true);
  await settle();
  expect(heard).toBeGreaterThan(0);
  expect(api.events().find((e) => e.title === "未审")?.review).toBe("wait");
});

test("reminders and the conversation are kept on this device only, and read again next time", async () => {
  const device = start(aide, { me: "did:zu:ada", now: NOW });
  const api = apiOn(device);
  await settle();
  expect(api.ready()).toBe(true);
  expect(api.reminders()).toEqual([]);
  expect(api.thread(CITY)).toBeUndefined();

  await api.setReminders([
    { id: "b", at: NOW + 2 * HOUR, text: "交稿" },
    { id: "a", at: NOW + HOUR, text: "喝水" },
    { id: "", at: NOW, text: "not one" } as never,
  ]);
  expect(api.reminders().map((r) => r.id)).toEqual(["a", "b"]);
  const thread = {
    day: "Wed Nov 18 2026|did:zu:city",
    msgs: [{ k: "m1", v: 0, kind: "me", text: "这周的活动" }],
    hist: [{ role: "user", content: "这周的活动" }],
  };
  await api.keepThread(CITY, thread);
  expect(api.thread(CITY)).toEqual(thread);

  // Kept with ctx.data only: nothing signed, nothing sent.
  expect(device.records()).toHaveLength(0);
  expect([...device.kept.keys()].sort()).toEqual(["aide/reminders\u0000all", `aide/thread\u0000${CITY}`]);

  const next = assistOf(again(device, new Map(device.kept)));
  expect(next.ready()).toBe(false);
  await settle();
  expect(next.ready()).toBe(true);
  expect(next.reminders().map((r) => r.text)).toEqual(["喝水", "交稿"]);
  expect(next.thread(CITY)).toEqual(thread);
});

test("a kept conversation that is not one is left out", () => {
  expect(threadOf("not json")).toBeUndefined();
  expect(threadOf(JSON.stringify({ day: 1, msgs: [], hist: [] }))).toBeUndefined();
  expect(threadOf(JSON.stringify({ day: "", msgs: [], hist: [] }))).toEqual({ day: "", msgs: [], hist: [] });
});

test("without the city's AI the model is off; other apps' abilities say what they wait for, offline as online", async () => {
  const device = start(aide, { me: "did:zu:ada", now: NOW, offline: true });
  const api = apiOn(device);
  await settle();
  expect(api.abilities({ city: CITY })).toEqual([]);
  expect(await api.policy()).toEqual({ on: false, runs: false });
  await expect(
    api.ask({ polis: CITY, now: "", screen: "", lang: "zh-Hans", messages: [{ role: "user", content: "嗨" }], tools: [] }),
  ).rejects.toThrow(NO_AI);
  await expect(api.act("events.join", { event: "did:zu:ada~talk" })).rejects.toThrow(
    "calling another app's ability (events.join) is not given to apps yet",
  );
  // Offline, what is this device's own still works.
  await api.setReminders([{ id: "a", at: NOW + HOUR, text: "喝水" }]);
  expect(api.reminders()).toHaveLength(1);
  expect(aide.grants).toEqual({ data: { read: ["aide/reminders", "aide/thread"], write: ["aide/reminders", "aide/thread"] } });
});

test("a coordinator's host that runs the AI with no key yet: off, with a key to set; a resident is not asked", async () => {
  const calls: string[] = [];
  const ai = async (call: string) => {
    calls.push(call);
    return { key: "missing", provider: "deepseek" };
  };
  const coordinator = apiOn(start(aide, { me: "did:zu:ada", roles: ["coordinator"], now: NOW, services: { ai } }));
  expect(await coordinator.policy()).toEqual({ on: false, runs: true });
  expect(calls).toEqual(["state"]);
  // A resident is not shown a service with no key (svc-kit.ts); one that is shown runs, as far as this device can tell.
  const resident = apiOn(start(aide, { me: "did:zu:bob", now: NOW, services: { ai } }));
  expect(await resident.policy()).toEqual({ on: true, runs: true });
  expect(calls).toEqual(["state"]);
});

const TOOL = {
  type: "function" as const,
  function: { name: "get_my_todo", description: "List the user's to-dos.", parameters: {} },
};

test("one round with the city's model: V0.2's rules as the system message, the conversation and tools checked, the answer's tool calls", async () => {
  const asked: ValueMap[] = [];
  const device = start(aide, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    now: NOW,
    services: {
      ai: async (call, input) => {
        if (call === "state") return { key: "ok", provider: "deepseek" };
        asked.push(input);
        return {
          text: "",
          calls: [{ id: "c1", type: "function", function: { name: "get_my_todo", arguments: "{}" } }],
          model: "m",
          tokens: 9,
          cut: false,
        };
      },
    },
  });
  const api = apiOn(device);
  expect(await api.policy()).toEqual({ on: true, runs: true });
  const answer = await api.ask({
    polis: CITY,
    now: "2026-11-18 20:00 周三",
    screen: "Today card: 圆桌 — 19:30",
    lang: "en",
    // A tool result left over at the start is cut off, as V0.2's server did.
    messages: [
      { role: "tool", tool_call_id: "old", content: "{}" },
      { role: "user", content: "我有什么待办" },
      {
        role: "assistant",
        content: "",
        reasoning_content: "…",
        tool_calls: [{ id: "c0", type: "function", function: { name: "get_my_todo", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "c0", content: "[]" },
    ],
    tools: [TOOL],
  });
  expect(answer).toEqual({
    role: "assistant",
    content: "",
    tool_calls: [{ id: "c1", type: "function", function: { name: "get_my_todo", arguments: "{}" } }],
  });
  // A coordinator's policy asks whether the key is there; the round itself is one chat.
  expect(device.calls.map((c) => `${c.service}/${c.call}`)).toEqual(["ai/state", "ai/chat"]);
  const input = asked[0] as { messages: { role: string; content: string }[]; tools: unknown[]; max: number; think: boolean };
  const [sys, ...rest] = input.messages;
  expect(sys?.role).toBe("system");
  expect(sys?.content.startsWith("你是城邦操作系统里「本城」这座城的助手。")).toBe(true);
  expect(sys?.content).toContain("现在是 2026-11-18 20:00 周三。");
  expect(sys?.content).toContain("用户身份：这座城的协调者（建城的人也算）");
  expect(sys?.content).toContain("对话里已经显示：Today card: 圆桌 — 19:30");
  expect(sys?.content).toContain("reply in the interface language (en)");
  expect(rest.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
  // The model's reasoning is not carried: the city's service takes no such field.
  expect(rest[1]).not.toHaveProperty("reasoning_content");
  expect(input.tools).toEqual([
    {
      type: "function",
      function: { name: "get_my_todo", description: "List the user's to-dos.", parameters: { type: "object", properties: {} } },
    },
  ]);
  expect(input).toMatchObject({ max: 800, think: false });

  // A tool V0.2's server would not read is refused before anything is asked.
  await expect(
    api.ask({
      polis: CITY,
      now: "",
      screen: "",
      lang: "",
      messages: [{ role: "user", content: "x" }],
      tools: [{ ...TOOL, function: { ...TOOL.function, name: "Bad-Name" } }],
    }),
  ).rejects.toThrow("看不懂这个请求");
  expect(asked).toHaveLength(1);
});

test("the city's AI saying no reaches the page as the service's failure", async () => {
  const device = start(aide, {
    me: "did:zu:ada",
    now: NOW,
    resident: false,
    services: {
      ai: async () => {
        throw failure("full");
      },
    },
  });
  const api = apiOn(device);
  await expect(
    api.ask({ polis: CITY, now: "", screen: "", lang: "", messages: [{ role: "user", content: "嗨" }], tools: [] }),
  ).rejects.toMatchObject({ word: "full" });
  const sys = ((device.calls[0]?.input.messages ?? []) as { content: string }[])[0]?.content;
  expect(sys).toContain("用户身份：参观这座城的人，还不是居民");
});
