// What 现场 hands to the view that came with pol (V0.2's live page): read
// from the records, answered at once; thoughts, likes and hides written as
// pol's live records; what waits for a city service says so.

import { ref } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import type { LiveEvent, LiveRoom } from "@pol/app-kit/views/live";
import { openSays, REFUSED } from "@pol/app-kit/views/live";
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
  // Nothing read yet: the list waits instead of saying no event is on.
  expect(api.settled()).toBe(false);

  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 60_000, body: { event: EVENT, text: "先讲问题" } });
  device.seed(GUEST, { type: "live/say", key: "s2", to: CITY, at: NOW - 30_000, body: { event: EVENT, text: "再讲方案" } });
  device.seed("did:zu:eve", { type: "live/say", key: "s3", to: CITY, body: { event: EVENT, text: "路过的广告" } });
  device.seed(HOST, { type: "live/lean", key: ref(GUEST, "s1"), to: CITY, body: {} });
  device.seed("did:zu:mallory", { type: "live/hide", key: ref(GUEST, "s1"), to: CITY, body: {} });
  device.seed(HOST, { type: "live/hide", key: ref(GUEST, "s2"), to: CITY, body: {} });

  const e = await read(api);
  expect(api.online()).toBe(false);
  expect(api.settled()).toBe(true);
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
  expect(api.canSay()).toBe(true);

  await expect(api.say(e, "匿名一句", false)).rejects.toThrow(REFUSED.alias);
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

  // Not a resident: nothing to write here, and the view is told so before anything is written.
  device.as("did:zu:visitor", [], false);
  expect(api.canSay()).toBe(false);
  await expect(api.say(e, "我也说一句", true)).rejects.toThrow(REFUSED.resident);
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
  await expect(api.restore(e, x)).rejects.toThrow(REFUSED.mine);
  expect(device.records("live/hide").map((r) => r.header.by)).toEqual(["did:zu:curator"]);

  await api.seed(e, "会前先想想");
  expect(device.records("live/say").some((r) => r.header.by === HOST)).toBe(true);

  device.as(GUEST, []);
  await expect(api.hide(e, id)).rejects.toThrow(REFUSED.host);
});

test("a host puts thoughts into the archive under the event; without the city's AI the room's views are off", async () => {
  const { device, api } = room();
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  const e = await read(api);
  const picked = openSays(api.stateOf(e));
  expect(await api.collect(e, picked, false)).toBe(1);
  expect(device.records("arc/item").map((r) => r.body)).toEqual([{ kind: "note", title: "先讲问题", text: "先讲问题", event: EVENT }]);
  // No summary to put in with them: only the thoughts go.
  expect(await api.collect(e, picked, true)).toBe(1);

  expect(api.aiOn()).toBe(false);
  expect(api.view(e)).toBeNull();
  expect(api.viewState(e)).toBe("off");
  expect(api.pending(e)).toBe(0);
  expect(api.viewOnce(e).view).toBeNull();
  await api.ask(EVENT, true);
  expect(device.calls).toEqual([]);
  // Live captions need a stream the city does not give.
  expect(api.sttOn()).toBe(false);
  expect(() => api.captions(e, () => {})).toThrow("speech-to-text");
});

const ANSWER = {
  views: [
    { name: "先问题", say: "先把问题讲清楚", of: [1, 3] },
    { name: "先方案", say: "直接给方案", of: [2] },
  ],
  agree: 3,
};

test("the host's device summarises the room with V0.2's prompt and signs it; every device draws it; others only read", async () => {
  const asked: { messages: unknown; json: unknown }[] = [];
  const device = start(live, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST],
    now: NOW,
    services: {
      ai: async (_call, input) => {
        asked.push({ messages: input.messages, json: input.json });
        return { text: `\`\`\`json\n${JSON.stringify(ANSWER)}\n\`\`\``, model: "m", tokens: 10, cut: false };
      },
    },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: {
      title: "圆桌",
      start: NOW - HOUR,
      end: NOW + HOUR,
      place: "大厅",
      about: "",
      tz: "Asia/Bangkok",
      scope: "polis",
      mods: ["did:zu:mod"],
    },
  });
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 3000, body: { event: EVENT, text: "先讲问题" } });
  device.seed(GUEST, { type: "live/say", key: "s2", to: CITY, at: NOW - 2000, body: { event: EVENT, text: "再讲方案" } });
  device.seed(HOST, { type: "live/say", key: "s3", to: CITY, at: NOW - 1000, body: { event: EVENT, text: "问题和方案\n都要" } });
  const api = device.shown()?.api as LiveRoom;
  const e = await read(api);
  // The shared kinds' fields: the zone, who sees it, the moderators the hosts named (and the reviewers in office).
  expect(e).toMatchObject({ tz: "Asia/Bangkok", scope: "polis", hosts: [HOST] });
  expect(e.mods).toEqual(expect.arrayContaining(["did:zu:mod", HOST]));

  expect(api.aiOn()).toBe(true);
  expect(api.viewState(e)).toBe("idle");
  expect(api.pending(e)).toBe(3);
  expect(api.tick(EVENT)).toBe("post");
  await api.ask(EVENT, true);
  // V0.2's own prompt, with the thoughts numbered by time, their likes, and their line breaks pressed out.
  expect(asked).toHaveLength(1);
  const [system, user] = (asked[0]?.messages ?? []) as { role: string; content: string }[];
  expect(system?.role).toBe("system");
  expect(system?.content.startsWith("你归纳一场活动里大家写下的想法。")).toBe(true);
  expect(user?.content).toBe("这一场活动：圆桌\n想法（共 3 条）：\n1 | 0 | 先讲问题\n2 | 0 | 再讲方案\n3 | 0 | 问题和方案 都要");
  expect(asked[0]?.json).toBe(true);

  const view = api.view(api.world().get(EVENT) ?? e);
  const tails = [`${GUEST}~s1`, `${GUEST}~s2`, `${HOST}~s3`].map((id) => id.slice(-8));
  expect(view).toMatchObject({
    t: NOW,
    n: 3,
    agree: tails[2],
    views: [
      { id: 0, name: "先问题", say: "先把问题讲清楚", slot: 0, of: [tails[0], tails[2]] },
      { id: 1, name: "先方案", say: "直接给方案", slot: 1, of: [tails[1]] },
    ],
  });
  expect(device.records("live/view")).toHaveLength(1);
  expect(api.pending(api.world().get(EVENT) ?? e)).toBe(0);
  // Nothing new: not asked again.
  device.tick(30_000);
  await api.ask(EVENT, true);
  expect(asked).toHaveLength(1);

  // A guest's device draws the host's summary, and never asks the model itself.
  device.as(GUEST, []);
  device.seed(GUEST, { type: "live/say", key: "s4", to: CITY, body: { event: EVENT, text: "第四条" } });
  device.seed(GUEST, { type: "live/say", key: "s5", to: CITY, body: { event: EVENT, text: "第五条" } });
  device.seed(GUEST, { type: "live/say", key: "s6", to: CITY, body: { event: EVENT, text: "第六条" } });
  await arrive(device);
  const later = api.world().get(EVENT) ?? e;
  expect(api.view(later)?.n).toBe(3);
  expect(api.pending(later)).toBe(3);
  device.tick(60_000);
  await api.ask(EVENT, true);
  expect(asked).toHaveLength(1);
  // A summary signed by someone who does not moderate the room is not drawn.
  device.seed(GUEST, { type: "live/view", key: EVENT, to: CITY, body: { event: EVENT, t: NOW + 999_999, n: 6, views: [] } });
  await arrive(device);
  expect(api.view(api.world().get(EVENT) ?? e)?.n).toBe(3);

  // The host puts the room's views in with the thoughts.
  device.as(HOST, ["coordinator"]);
  expect(await api.collect(later, [], true)).toBe(1);
  const map = device.records("arc/item").find((r) => String(r.body?.title).startsWith("全场"));
  expect(String(map?.body?.text)).toContain("先问题 · ");
  expect(String(map?.body?.text)).toContain("共识");
});

test("the city's AI saying no leaves the room as it was; offline, nothing is asked of it", async () => {
  const device = start(live, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST],
    now: NOW,
    services: {
      ai: async () => {
        throw failure("full");
      },
    },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "", about: "" },
  });
  for (const k of ["a", "b", "c"]) device.seed(GUEST, { type: "live/say", key: k, to: CITY, body: { event: EVENT, text: k } });
  const api = device.shown()?.api as LiveRoom;
  const e = await read(api);
  await api.ask(EVENT, true);
  expect(device.calls).toHaveLength(1);
  expect(api.view(e)).toBeNull();
  expect(api.viewState(api.world().get(EVENT) ?? e)).toBe("idle");
  // It waits a minute after a failure.
  device.tick(30_000);
  await api.ask(EVENT, true);
  expect(device.calls).toHaveLength(1);
  device.online(false);
  device.tick(60_000);
  await api.ask(EVENT, true);
  expect(device.calls.at(-1)?.service).toBe("ai");
  expect(device.records("live/view")).toEqual([]);
});

test("someone is on air while a host or recorder has a take running that was heard from lately", async () => {
  const { device, api } = room(GUEST, []);
  device.seed(HOST, { type: "tape/take", key: "t1", to: CITY, body: { event: EVENT, title: "圆桌", start: NOW - 60_000 } });
  // A resident who neither hosts nor records it does not count.
  device.seed(GUEST, { type: "tape/take", key: "t2", to: CITY, body: { event: EVENT, title: "圆桌", start: NOW } });
  const e = await read(api);
  expect(api.onAir(e)).toBe(true);
  device.tick(8 * 60_000);
  expect(api.onAir(e)).toBe(false);
  // A part recorded lately keeps it on air.
  device.seed(HOST, {
    type: "tape/part",
    key: "t1-p1",
    to: CITY,
    body: { take: `${HOST}~t1`, n: 1, t0: 300_000, dur: 300_000, file: "x", size: 1, mime: "audio/webm", lv: "" },
  });
  await arrive(device);
  expect(api.onAir(api.world().get(EVENT) ?? e)).toBe(true);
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
