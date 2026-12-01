import { ref } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as live from "../src/index.ts";
import { REFUSED } from "../src/live.ts";
import type { Live, LiveModel, Room } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const EVENT = ref(HOST, "talk");

type Device = ReturnType<typeof start>;

function room(me = HOST, roles: ("coordinator" | "curator")[] = ["coordinator"], options: Parameters<typeof start>[1] = {}) {
  const device = start(live, { me, roles, residents: [HOST, GUEST], now: NOW, ...options });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "大厅", about: "", live: true },
  });
  device.seed(HOST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  return { device, model: device.model<LiveModel>("live") };
}

const now = (model: LiveModel): Live => model.sources.live.getSnapshot();
const roomOf = (model: LiveModel, id = EVENT): Room => {
  const r = now(model).rooms.get(id);
  if (!r) throw new Error("the room was not read");
  return r;
};
const arrive = async (device: Device): Promise<void> => {
  device.online(true);
  await device.settle();
};

test("the room is read from the records here: the event, residents' thoughts, likes, and hides by those who moderate", async () => {
  const { device, model } = room();
  expect(now(model)).toMatchObject({ read: false, settled: false });
  expect(now(model).events.size).toBe(0);

  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 60_000, body: { event: EVENT, text: "先讲问题" } });
  device.seed(GUEST, { type: "live/say", key: "s2", to: CITY, at: NOW - 30_000, body: { event: EVENT, text: "再讲方案" } });
  device.seed("did:zu:eve", { type: "live/say", key: "s3", to: CITY, body: { event: EVENT, text: "路过的广告" } });
  device.seed(HOST, { type: "live/lean", key: ref(GUEST, "s1"), to: CITY, body: {} });
  device.seed("did:zu:mallory", { type: "live/hide", key: ref(GUEST, "s1"), to: CITY, body: {} });
  device.seed(HOST, { type: "live/hide", key: ref(GUEST, "s2"), to: CITY, body: {} });
  let changes = 0;
  model.sources.live.subscribe(() => changes++);
  await device.settle();

  const snapshot = now(model);
  expect(changes).toBe(1);
  expect(snapshot).toMatchObject({ read: true, settled: true, me: HOST, ai: false });
  expect(snapshot.city).toEqual({ id: CITY, name: "本城", resident: true, manage: true });
  const e = snapshot.events.get(EVENT);
  expect(e).toMatchObject({ title: "圆桌", polis: CITY, review: "ok", hosts: [HOST] });
  expect([...(e?.going ?? [])]).toEqual([HOST]);
  const r = roomOf(model);
  expect(r.open.map((x) => [x.text, x.ups])).toEqual([["先讲问题", 1]]);
  expect(r.hidden.map((x) => x.text)).toEqual(["再讲方案"]);
  expect(r.placed).toMatchObject({ total: 2, people: 2, undecided: 2, mine: "u" });
  expect(r).toMatchObject({ view: null, views: [], agree: null, heard: "off", pending: 0 });
});

test("reading again reads this device alone, and a room that did not change is the same room", async () => {
  const { device, model } = room();
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  await device.settle();
  const first = now(model);
  const r = roomOf(model);

  await arrive(device);
  expect(now(model)).toBe(first);
  expect(refresh).not.toHaveBeenCalled();

  device.seed(HOST, {
    type: "ev/event",
    key: "later",
    to: CITY,
    body: { title: "夜谈", start: NOW + HOUR, end: NOW + 2 * HOUR, place: "", about: "", live: true },
  });
  device.seed(GUEST, { type: "live/say", key: "s2", to: CITY, body: { event: ref(HOST, "later"), text: "晚上见" } });
  await arrive(device);
  expect(now(model)).not.toBe(first);
  expect(roomOf(model)).toBe(r);
  expect(now(model).events.get(EVENT)).toBe(first.events.get(EVENT));
  expect(roomOf(model, ref(HOST, "later")).open.map((x) => x.text)).toEqual(["晚上见"]);
});

test("a resident writes under their name and likes; someone who does not live here writes nothing", async () => {
  const { device, model } = room(GUEST, []);
  await device.settle();
  expect(now(model).city.resident).toBe(true);

  await model.say(EVENT, "  后半场留给提问  ");
  expect(device.records("live/say").map((r) => [r.header.by, r.header.to, r.body])).toEqual([
    [GUEST, CITY, { event: EVENT, text: "后半场留给提问" }],
  ]);
  expect(roomOf(model).open.map((x) => x.by)).toEqual([GUEST]);

  device.seed(HOST, {
    type: "ev/event",
    key: "closed",
    to: CITY,
    body: { title: "关闭现场的会", start: NOW - HOUR, end: NOW + HOUR, place: "大厅", about: "" },
  });
  await arrive(device);
  const closedId = ref(HOST, "closed");
  await expect(model.say(closedId, "想说一句")).rejects.toThrow(REFUSED.off);
  await expect(model.like(closedId, "x", true)).rejects.toThrow(REFUSED.off);

  device.seed(HOST, { type: "live/say", key: "h1", to: CITY, body: { event: EVENT, text: "主办的一句" } });
  await arrive(device);
  const theirs = roomOf(model).open.find((x) => x.by === HOST);
  if (!theirs) throw new Error("the host's thought is not there");
  await model.like(EVENT, theirs.id, true);
  expect(device.records("live/lean").map((r) => [r.header.by, r.header.key])).toEqual([[GUEST, theirs.id]]);
  expect(
    roomOf(model)
      .open.find((x) => x.id === theirs.id)
      ?.likes.has(GUEST),
  ).toBe(true);
  await model.like(EVENT, theirs.id, false);
  expect(device.records("live/lean")).toHaveLength(0);

  device.as("did:zu:visitor", [], false);
  await expect(model.say(EVENT, "我也说一句")).rejects.toThrow(REFUSED.resident);
  expect(device.records("live/say")).toHaveLength(2);
});

test("a host hides, restores and seeds; no one else can; another host's hide stays until they take it back", async () => {
  const { device, model } = room();
  device.office("curator", ["did:zu:curator"]);
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "这段可以更短" } });
  await device.settle();
  const id = ref(GUEST, "s1");

  await model.hide(EVENT, id);
  expect(device.records("live/hide").map((r) => [r.header.by, r.header.key])).toEqual([[HOST, id]]);
  expect(roomOf(model).hidden.map((x) => x.id)).toEqual([id]);
  await model.restore(EVENT, id);
  expect(device.records("live/hide")).toHaveLength(0);
  expect(roomOf(model).open.map((x) => x.id)).toEqual([id]);

  device.seed("did:zu:curator", { type: "live/hide", key: id, to: CITY, body: {} });
  await model.hide(EVENT, id);
  await arrive(device);
  await expect(model.restore(EVENT, id)).rejects.toThrow(REFUSED.mine);
  expect(device.records("live/hide").map((r) => r.header.by)).toEqual(["did:zu:curator"]);

  await model.seed(EVENT, "会前先想想");
  expect(device.records("live/say").some((r) => r.header.by === HOST)).toBe(true);

  device.as(GUEST, []);
  await expect(model.hide(EVENT, id)).rejects.toThrow(REFUSED.host);
  await expect(model.seal(EVENT)).rejects.toThrow(REFUSED.host);
});

test("a host seals a single deterministic live/report with a CID pack (offline-ready, updatable in place, no companion arc/item)", async () => {
  const { device, model } = room(HOST, [], { offline: true });
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  await device.settle();
  expect(roomOf(model).report).toBeNull();

  await model.seal(EVENT, { title: "现场讨论", about: "第一版说明" });
  expect(device.records("arc/item")).toEqual([]);
  expect(device.records("live/report")).toHaveLength(1);
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论", about: "第一版说明" });

  const firstBody = device.records("live/report")[0]?.body as { pack: { file: string; blob?: { $type: string } } };
  expect(firstBody.pack.blob?.$type).toBe("blob");
  const bytes = await device.ctx.files.read(firstBody.pack.file);
  expect(bytes).toBeDefined();

  device.tick(5000);
  await model.seal(EVENT, { title: "现场讨论（修订）", about: "更新后的说明" });
  expect(device.records("live/report")).toHaveLength(1);
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论（修订）", about: "更新后的说明" });

  expect(now(model).ai).toBe(false);
  expect(roomOf(model)).toMatchObject({ view: null, heard: "off", pending: 0 });
  await model.ask(EVENT, true);
  await model.poll(EVENT);
  expect(device.calls).toEqual([]);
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
  const model = device.model<LiveModel>("live");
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
  await device.settle();
  const e = now(model).events.get(EVENT);
  expect(e).toMatchObject({ tz: "Asia/Bangkok", scope: "polis", hosts: [HOST] });
  expect(e?.mods).toEqual(expect.arrayContaining(["did:zu:mod", HOST]));

  expect(now(model).ai).toBe(true);
  expect(roomOf(model)).toMatchObject({ heard: "idle", pending: 3 });
  await model.poll(EVENT);
  expect(asked).toHaveLength(1);
  const [system, user] = (asked[0]?.messages ?? []) as { role: string; content: string }[];
  expect(system?.role).toBe("system");
  expect(system?.content.startsWith("你归纳一场活动里大家写下的想法。")).toBe(true);
  expect(user?.content).toBe("这一场活动：圆桌\n想法（共 3 条）：\n1 | 0 | 先讲问题\n2 | 0 | 再讲方案\n3 | 0 | 问题和方案 都要");
  expect(asked[0]?.json).toBe(true);

  const tails = [`${GUEST}~s1`, `${GUEST}~s2`, `${HOST}~s3`].map((id) => id.slice(-8));
  expect(roomOf(model).view).toMatchObject({
    t: NOW,
    n: 3,
    agree: tails[2],
    views: [
      { id: 0, name: "先问题", say: "先把问题讲清楚", slot: 0, of: [tails[0], tails[2]] },
      { id: 1, name: "先方案", say: "直接给方案", slot: 1, of: [tails[1]] },
    ],
  });
  expect(roomOf(model).views.map((v) => [v.name, v.says.map((x) => x.text)])).toEqual([
    ["先问题", ["先讲问题", "问题和方案\n都要"]],
    ["先方案", ["再讲方案"]],
  ]);
  expect(roomOf(model).agree?.text).toBe("问题和方案\n都要");
  expect(device.records("live/view")).toHaveLength(1);
  expect(roomOf(model).pending).toBe(0);
  device.tick(30_000);
  await model.ask(EVENT, true);
  expect(asked).toHaveLength(1);

  device.as(GUEST, []);
  device.seed(GUEST, { type: "live/say", key: "s4", to: CITY, body: { event: EVENT, text: "第四条" } });
  device.seed(GUEST, { type: "live/say", key: "s5", to: CITY, body: { event: EVENT, text: "第五条" } });
  device.seed(GUEST, { type: "live/say", key: "s6", to: CITY, body: { event: EVENT, text: "第六条" } });
  await arrive(device);
  expect(roomOf(model).view?.n).toBe(3);
  expect(roomOf(model).pending).toBe(3);
  device.tick(60_000);
  await model.ask(EVENT, true);
  expect(asked).toHaveLength(1);
  device.seed(GUEST, { type: "live/view", key: EVENT, to: CITY, body: { event: EVENT, t: NOW + 999_999, n: 6, views: [] } });
  await arrive(device);
  expect(roomOf(model).view?.n).toBe(3);

  device.as(HOST, ["coordinator"]);
  await model.seal(EVENT);
  const [rep] = device.records("live/report");
  expect(rep?.body).toMatchObject({ event: EVENT, title: "现场讨论", says: 6 });
});

test("in a closed city the host's device asks the city's AI for no summary: the city takes no new record (zumind 0184)", async () => {
  const asked: unknown[] = [];
  const { device, model } = room(HOST, ["coordinator"], {
    services: {
      ai: async (_call, input) => {
        asked.push(input);
        return { text: JSON.stringify(ANSWER), model: "m", tokens: 10, cut: false };
      },
    },
  });
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 3000, body: { event: EVENT, text: "先讲问题" } });
  device.seed(GUEST, { type: "live/say", key: "s2", to: CITY, at: NOW - 2000, body: { event: EVENT, text: "再讲方案" } });
  device.seed(HOST, { type: "live/say", key: "s3", to: CITY, at: NOW - 1000, body: { event: EVENT, text: "都要" } });
  await device.settle();
  expect(roomOf(model)).toMatchObject({ heard: "idle", pending: 3 });
  const open = device.ctx.city.source.getSnapshot();
  vi.spyOn(device.ctx.city.source, "getSnapshot").mockReturnValue({ ...open, closed: NOW - HOUR });
  await model.poll(EVENT);
  await model.ask(EVENT, true);
  await expect(model.seal(EVENT)).rejects.toThrow(REFUSED.closed);
  expect(asked).toEqual([]);
  expect(device.records("live/view")).toEqual([]);
  expect(device.records("live/report")).toEqual([]);
});

test("the city's AI saying no leaves the room as it was; offline, nothing is kept from it", async () => {
  const { device, model } = room(HOST, ["coordinator"], {
    services: {
      ai: async () => {
        throw failure("full");
      },
    },
  });
  for (const k of ["a", "b", "c"]) device.seed(GUEST, { type: "live/say", key: k, to: CITY, body: { event: EVENT, text: k } });
  await device.settle();
  await model.ask(EVENT, true);
  expect(device.calls).toHaveLength(1);
  expect(roomOf(model)).toMatchObject({ view: null, heard: "idle" });
  device.tick(30_000);
  await model.ask(EVENT, true);
  expect(device.calls).toHaveLength(1);
  device.online(false);
  device.tick(60_000);
  await model.ask(EVENT, true);
  expect(device.calls.at(-1)?.service).toBe("ai");
  expect(device.records("live/view")).toEqual([]);
});

test("the room closes two hours after the event ends: what the page draws says so once it looks again", async () => {
  const { device, model } = room(HOST, ["coordinator"], {
    services: { ai: async () => ({ text: "{}", model: "m", tokens: 1, cut: false }) },
  });
  await device.settle();
  expect(roomOf(model).heard).toBe("idle");
  device.tick(4 * HOUR);
  await model.ask(EVENT, false);
  expect(roomOf(model).heard).toBe("off");
});

test("with no way to the city, a thought is kept on the device and shown as not yet sent", async () => {
  const { device, model } = room(GUEST, [], { offline: true });
  await device.settle();
  await model.say(EVENT, "断网时写的");
  const [x] = roomOf(model).open;
  expect(x?.text).toBe("断网时写的");
  expect(x?.pending).toBe(true);
  device.online(true);
  await device.settle();
  expect(roomOf(model).open[0]?.pending).toBe(false);
});

test("someone with no identity here reads the room, and a like goes to the store, which asks for one and refuses it", async () => {
  const { device, model } = room("", []);
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  await device.settle();
  expect(roomOf(model).open.map((x) => x.text)).toEqual(["先讲问题"]);
  await expect(model.like(EVENT, ref(GUEST, "s1"), true)).rejects.toMatchObject({ word: "auth" });
  expect(device.askedForIdentity).toBe(1);
  expect(device.records("live/lean")).toHaveLength(0);
});

const capability = (at: number, enabled: boolean) => ({
  type: "ev/capability",
  key: `${EVENT}~live`,
  to: CITY,
  at,
  body: { event: EVENT, capability: "live", enabled },
});

test("the room follows the event's live capability: an explicit off closes it to new thoughts, history keeps it on", async () => {
  const { device, model } = room(HOST, []);
  await device.settle();
  expect(now(model).events.get(EVENT)?.live).toBe(true);

  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  device.seed(HOST, capability(NOW - 1000, false));
  await arrive(device);
  expect(now(model).events.get(EVENT)?.live).toBeUndefined();
  expect(roomOf(model).open.map((x) => x.text)).toEqual(["先讲问题"]);
  await expect(model.seed(EVENT, "再加一条")).rejects.toThrow(REFUSED.off);
  await expect(model.like(EVENT, ref(GUEST, "s1"), true)).rejects.toThrow(REFUSED.off);

  device.seed(GUEST, capability(NOW, true));
  await arrive(device);
  expect(now(model).events.get(EVENT)?.live).toBeUndefined();

  device.seed(HOST, {
    type: "ev/event",
    key: "old",
    to: CITY,
    body: { title: "旧场", start: NOW - 3 * HOUR, end: NOW - 2 * HOUR, place: "", about: "" },
  });
  device.seed(GUEST, { type: "live/say", key: "o1", to: CITY, body: { event: ref(HOST, "old"), text: "旧想法" } });
  await arrive(device);
  expect(now(model).events.get(ref(HOST, "old"))?.live).toBe(true);
});

test("a seal written offline shows as not yet sent and is kept once, without the city's AI", async () => {
  const { device, model } = room(HOST, [], { offline: true });
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  await device.settle();
  expect(now(model).ai).toBe(false);
  await expect(model.draftAbout(EVENT)).rejects.toThrow(REFUSED.noAi);

  await model.seal(EVENT, { title: "现场讨论", about: "人工写的说明" });
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论", about: "人工写的说明", pending: true });
  expect(roomOf(model).open.map((x) => x.text)).toEqual(["先讲问题"]);

  await arrive(device);
  expect(roomOf(model).report?.pending).toBe(false);
  expect(device.records("live/report")).toHaveLength(1);
  await arrive(device);
  expect(device.records("live/report")).toHaveLength(1);
});

test("with 现场 switched off the host seals nothing new and asks the city's AI for nothing, on line or off; a report sealed before stays", async () => {
  const asked: unknown[] = [];
  const { device, model } = room(HOST, ["coordinator"], {
    services: {
      ai: async (_call, input) => {
        asked.push(input);
        return { text: JSON.stringify(ANSWER), model: "m", tokens: 10, cut: false };
      },
    },
  });
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 3000, body: { event: EVENT, text: "先讲问题" } });
  await device.settle();
  await model.seal(EVENT, { title: "现场讨论", about: "开着时封存的" });
  await arrive(device);
  expect(device.records("live/report")).toHaveLength(1);

  device.seed(HOST, capability(NOW - 1000, false));
  await arrive(device);
  expect(now(model).events.get(EVENT)?.live).toBeUndefined();
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论", about: "开着时封存的" });

  await model.poll(EVENT);
  await model.ask(EVENT, true);
  await expect(model.seal(EVENT, { title: "关了以后", about: "" })).rejects.toThrow(REFUSED.off);
  await expect(model.draftAbout(EVENT)).rejects.toThrow(REFUSED.off);
  device.online(false);
  await expect(model.seal(EVENT, { title: "断网也不行", about: "" })).rejects.toThrow(REFUSED.off);
  expect(asked).toEqual([]);
  expect(device.records("live/view")).toEqual([]);
  expect(device.records("live/report")).toHaveLength(1);
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论", about: "开着时封存的" });
});
