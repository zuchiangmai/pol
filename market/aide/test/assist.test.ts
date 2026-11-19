// What 助手 hands to its view: the city's events folded from the calendar,
// the reminders and the conversation kept on this device only, and the
// missing capabilities (the city's model, other apps' abilities) failing in
// words that say what they wait for.

import { start } from "@pol/app-kit/testing";
import type { AideApi } from "@pol/app-kit/views/aide";
import { expect, test } from "vitest";
import { assistOf, threadOf } from "../src/assist.ts";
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

test("the city's model and other apps' abilities say what they wait for, offline as online", async () => {
  const device = start(aide, { me: "did:zu:ada", now: NOW, offline: true });
  const api = apiOn(device);
  await settle();
  expect(api.abilities({ city: CITY })).toEqual([]);
  await expect(api.policy()).rejects.toThrow("the city's AI service is not given to apps yet");
  await expect(api.ask({ polis: CITY, now: "", screen: "", lang: "zh-Hans", messages: [], tools: [] })).rejects.toThrow(
    "the city's AI service is not given to apps yet",
  );
  await expect(api.act("events.join", { event: "did:zu:ada~talk" })).rejects.toThrow(
    "calling another app's ability (events.join) is not given to apps yet",
  );
  // Offline, what is this device's own still works.
  await api.setReminders([{ id: "a", at: NOW + HOUR, text: "喝水" }]);
  expect(api.reminders()).toHaveLength(1);
  expect(aide.grants).toEqual({ data: { read: ["aide/reminders", "aide/thread"], write: ["aide/reminders", "aide/thread"] } });
});
