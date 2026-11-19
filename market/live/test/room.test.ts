// What 现场 hands to the view that came with pol (V0.2's live page): read
// from the records, answered at once; thoughts, likes and hides written as
// pol's live records; what waits for a city service says so.

import { ref } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { LiveEvent, LiveRoom } from "@pol/app-kit/views/live";
import { openSays } from "@pol/app-kit/views/live";
import { expect, test } from "vitest";
import * as live from "../src/index.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const EVENT = ref(HOST, "talk");

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

// The host is a coordinator, so the event needs no review.
function room(me = HOST, roles: ("coordinator" | "curator")[] = ["coordinator"], offline = false) {
  const device = start(live, { me, roles, residents: [HOST, GUEST], now: NOW, offline });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "大厅", about: "" },
  });
  device.seed(HOST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  const shown = device.shown();
  expect(shown?.view).toBe("live");
  return { device, api: shown?.api as LiveRoom };
}

/** Records seeded after the first reading: the store says something changed, as it does when records arrive. */
const arrive = async (device: ReturnType<typeof start>): Promise<void> => {
  device.online(true);
  await settle();
};

const read = async (api: LiveRoom): Promise<LiveEvent> => {
  api.look(EVENT);
  await settle();
  const e = api.world().get(EVENT);
  if (!e) throw new Error("the event was not read");
  return e;
};

test("the room answers at once, from what it read: the event, residents' thoughts, likes, and hides by those who moderate", async () => {
  const { device, api } = room();
  // Before anything is read: nothing, no waiting, and the view may still say it is looking.
  expect(api.world().size).toBe(0);
  expect(api.online()).toBe(true);

  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 60_000, body: { event: EVENT, text: "先讲问题" } });
  device.seed(GUEST, { type: "live/say", key: "s2", to: CITY, at: NOW - 30_000, body: { event: EVENT, text: "再讲方案" } });
  device.seed("did:zu:eve", { type: "live/say", key: "s3", to: CITY, body: { event: EVENT, text: "路过的广告" } });
  device.seed(HOST, { type: "live/lean", key: ref(GUEST, "s1"), to: CITY, body: {} });
  device.seed("did:zu:mallory", { type: "live/hide", key: ref(GUEST, "s1"), to: CITY, body: {} });
  device.seed(HOST, { type: "live/hide", key: ref(GUEST, "s2"), to: CITY, body: {} });

  const e = await read(api);
  expect(api.online()).toBe(false);
  expect(e).toMatchObject({ title: "圆桌", polis: CITY, review: "ok", hosts: [HOST] });
  expect([...e.going]).toEqual([HOST]);
  const s = api.stateOf(e);
  expect([...s.says.values()].map((x) => [x.text, x.ups, x.state])).toEqual([
    ["再讲方案", 0, "hide"],
    ["先讲问题", 1, "open"],
  ]);
  // The same answer until something is read again.
  expect(api.stateOf(e)).toBe(s);
  expect(api.mine(e, HOST)).toBe(true);
  expect(api.myAlias(e)).toBe(HOST);
  // The guest wrote one open thought and the host liked it: two people, both undecided while there is no summary.
  expect(api.placed(e, s)).toMatchObject({ total: 2, people: 2, undecided: 2, mine: "u" });
});

test("a resident writes under their name and likes; an unnamed thought waits for aliases", async () => {
  const { device, api } = room(GUEST, []);
  const e = await read(api);

  await expect(api.say(e, "匿名一句", false)).rejects.toThrow("化名");
  expect(device.records("live/say")).toHaveLength(0);

  await api.say(e, "  后半场留给提问  ", true);
  expect(device.records("live/say").map((r) => [r.header.by, r.header.to, r.body])).toEqual([
    [GUEST, CITY, { event: EVENT, text: "后半场留给提问" }],
  ]);
  const [mine] = openSays(api.stateOf(e));
  if (!mine) throw new Error("the thought is not there");
  expect(mine.named).toBe(true);

  device.seed(HOST, { type: "live/say", key: "h1", to: CITY, body: { event: EVENT, text: "主办的一句" } });
  await arrive(device);
  const theirs = openSays(api.stateOf(await read(api))).find((x) => x.by === HOST);
  if (!theirs) throw new Error("the host's thought is not there");
  await api.like(e, theirs, true);
  expect(device.records("live/lean").map((r) => [r.header.by, r.header.key])).toEqual([[GUEST, theirs.id]]);
  expect(
    openSays(api.stateOf(e))
      .find((x) => x.id === theirs.id)
      ?.likes.has(GUEST),
  ).toBe(true);
  await api.like(e, theirs, false);
  expect(device.records("live/lean")).toHaveLength(0);

  // Not a resident: nothing to write here.
  device.as("did:zu:visitor", [], false);
  await expect(api.say(e, "我也说一句", true)).rejects.toThrow("本城居民才能发表。");
});

test("a host hides, restores and seeds; no one else can; another host's hide stays until they take it back", async () => {
  const { device, api } = room();
  device.office("curator", ["did:zu:curator"]);
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "这段可以更短" } });
  const e = await read(api);
  const id = ref(GUEST, "s1");

  await api.hide(e, id);
  expect(device.records("live/hide").map((r) => [r.header.by, r.header.key])).toEqual([[HOST, id]]);
  let [x] = [...api.stateOf(e).says.values()];
  expect(x?.state).toBe("hide");
  if (!x) return;
  await api.restore(e, x);
  expect(device.records("live/hide")).toHaveLength(0);
  expect(openSays(api.stateOf(e)).map((t) => t.id)).toEqual([id]);

  // A curator hid it too: the host takes back only their own hide, and is told why it stays hidden.
  device.seed("did:zu:curator", { type: "live/hide", key: id, to: CITY, body: {} });
  await api.hide(e, id);
  await arrive(device);
  [x] = [...api.stateOf(await read(api)).says.values()];
  if (!x) return;
  await expect(api.restore(e, x)).rejects.toThrow("另一位主办");
  expect(device.records("live/hide").map((r) => r.header.by)).toEqual(["did:zu:curator"]);

  await api.seed(e, "会前先想想");
  expect(device.records("live/say").some((r) => r.header.by === HOST)).toBe(true);

  device.as(GUEST, []);
  await expect(api.hide(e, id)).rejects.toThrow("只有主办");
});

test("a host puts thoughts into the archive under the event; the room's views wait for the city's AI", async () => {
  const { device, api } = room();
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  const e = await read(api);
  const picked = openSays(api.stateOf(e));
  expect(await api.collect(e, picked, false)).toBe(1);
  expect(device.records("arc/item").map((r) => r.body)).toEqual([{ kind: "note", title: "先讲问题", text: "先讲问题", event: EVENT }]);
  await expect(api.collect(e, picked, true)).rejects.toThrow("AI");

  expect(api.aiOn()).toBe(false);
  expect(api.view(e)).toBeNull();
  expect(api.viewState(e)).toBe("");
  expect(api.pending(e)).toBe(0);
  expect(api.viewOnce(e).view).toBeNull();
  await expect(api.ask(EVENT, true)).rejects.toThrow("the city's AI service is not carried yet");
  expect(api.sttOn()).toBe(false);
  expect(api.onAir(e)).toBe(false);
  expect(() => api.captions(e, () => {})).toThrow("speech-to-text");
});

test("with no way to the city, a thought is kept on the device and shown as not yet sent", async () => {
  const { device, api } = room(GUEST, [], true);
  const e = await read(api);
  await api.say(e, "断网时写的", true);
  const [x] = openSays(api.stateOf(e));
  expect(x?.text).toBe("断网时写的");
  expect(x?.pending).toBe(true);
  device.online(true);
  await settle();
  expect(openSays(api.stateOf(api.world().get(EVENT) ?? e))[0]?.pending).toBe(false);
});
