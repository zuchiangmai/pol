import { ref, unwrapOutcome } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import { encode, toMultikey, type ValueMap, verify } from "@pol/zu";
import { blindIssue, blindKeyPair, blindVerify } from "@pol/zu/blind";
import { expect, test, vi } from "vitest";
import * as live from "../src/index.ts";
import { REFUSED } from "../src/live.ts";
import type { Live, LiveModel, Room } from "../src/model.ts";
import { RULES_FROM } from "../src/phase.ts";

const NOW = Date.UTC(2026, 11, 8, 12, 0);
const HOUR = 3_600_000;
const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const EVENT = ref(HOST, "talk");
const VOICES = ["did:zu:g2", "did:zu:g3", "did:zu:g4"];

type Device = ReturnType<typeof start>;

const checkIn = (device: Device, who: string, at = NOW - HOUR): void =>
  device.seed(HOST, { type: "ev/seen", key: `talk~${who}`, to: CITY, at, body: { who, event: EVENT, how: "manual" } });

function room(me = HOST, roles: ("coordinator" | "curator")[] = ["coordinator"], options: Parameters<typeof start>[1] = {}) {
  const device = start(live, { me, roles, residents: [HOST, GUEST], now: NOW, ...options });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "大厅", about: "", live: true, checkin: "host" },
  });
  device.seed(HOST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  device.seed(GUEST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  checkIn(device, GUEST);
  return { device, model: device.model<LiveModel>("live") };
}

const voices = (device: Device): void => {
  for (const who of VOICES) {
    device.seed(who, { type: "ev/join", key: EVENT, to: CITY, body: {} });
    checkIn(device, who);
  }
};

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
  expect(e).toMatchObject({ going: 2, approved: 2, here: 1, amGoing: true, amApproved: true, amHere: false, canWrite: true });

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
  device.seed(HOST, { type: "live/say", key: "s2", to: CITY, body: { event: ref(HOST, "later"), text: "晚上见" } });
  await arrive(device);
  expect(now(model)).not.toBe(first);
  expect(roomOf(model)).toBe(r);
  expect(now(model).events.get(EVENT)).toBe(first.events.get(EVENT));
  expect(roomOf(model, ref(HOST, "later")).open.map((x) => x.text)).toEqual(["晚上见"]);
});

test("someone checked in with a sign-up that stands writes under their name and likes; someone else writes nothing", async () => {
  const { device, model } = room(GUEST, []);
  await device.settle();
  expect(now(model).city.resident).toBe(true);

  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "  后半场留给提问  " }));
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
  await expect(unwrapOutcome(model.commands.ask.run({ event: closedId, text: "想说一句" }))).rejects.toThrow(REFUSED.off);
  await expect(unwrapOutcome(model.commands.lean.run({ event: closedId, thought: "x", on: true }))).rejects.toThrow(REFUSED.elsewhere);

  device.seed(HOST, { type: "live/say", key: "h1", to: CITY, body: { event: EVENT, text: "主办的一句" } });
  await arrive(device);
  const theirs = roomOf(model).open.find((x) => x.by === HOST);
  if (!theirs) throw new Error("the host's thought is not there");
  await unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: theirs.id, on: true }));
  expect(device.records("live/lean").map((r) => [r.header.by, r.header.key])).toEqual([[GUEST, theirs.id]]);
  expect(
    roomOf(model)
      .open.find((x) => x.id === theirs.id)
      ?.likes.has(GUEST),
  ).toBe(true);
  await unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: theirs.id, on: false }));
  expect(device.records("live/lean")).toHaveLength(0);

  device.as("did:zu:visitor", [], false);
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "我也说一句" }))).rejects.toThrow(REFUSED.writer);
  expect(device.records("live/say")).toHaveLength(2);
});

test("a host hides and restores; no one else can; another host's hide stays until they take it back", async () => {
  const { device, model } = room();
  device.office("curator", ["did:zu:curator"]);
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "这段可以更短" } });
  await device.settle();
  const id = ref(GUEST, "s1");

  await unwrapOutcome(model.commands.hide.run({ event: EVENT, thought: id }));
  expect(device.records("live/hide").map((r) => [r.header.by, r.header.key])).toEqual([[HOST, id]]);
  expect(roomOf(model).hidden.map((x) => x.id)).toEqual([id]);
  await unwrapOutcome(model.commands.restore.run({ event: EVENT, thought: id }));
  expect(device.records("live/hide")).toHaveLength(0);
  expect(roomOf(model).open.map((x) => x.id)).toEqual([id]);

  device.seed("did:zu:curator", { type: "live/hide", key: id, to: CITY, body: {} });
  await unwrapOutcome(model.commands.hide.run({ event: EVENT, thought: id }));
  await arrive(device);
  await expect(unwrapOutcome(model.commands.restore.run({ event: EVENT, thought: id }))).rejects.toThrow(REFUSED.mine);
  expect(device.records("live/hide").map((r) => r.header.by)).toEqual(["did:zu:curator"]);

  device.as(GUEST, []);
  await expect(unwrapOutcome(model.commands.hide.run({ event: EVENT, thought: id }))).rejects.toThrow(REFUSED.host);
  await expect(unwrapOutcome(model.commands.seal.run({ event: EVENT }))).rejects.toThrow(REFUSED.host);
});

test("a host seals a single deterministic live/report with a CID pack (offline-ready, updatable in place, no companion arc/item)", async () => {
  const { device, model } = room(HOST, [], { offline: true });
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "先讲问题" } });
  await device.settle();
  expect(roomOf(model).report).toBeNull();

  await unwrapOutcome(model.commands.seal.run({ event: EVENT, ...{ title: "现场讨论", about: "第一版说明" } }));
  expect(device.records("arc/item")).toEqual([]);
  expect(device.records("live/report")).toHaveLength(1);
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论", about: "第一版说明" });

  const firstBody = device.records("live/report")[0]?.body as { pack: { file: string; blob?: { $type: string } } };
  expect(firstBody.pack.blob?.$type).toBe("blob");
  const bytes = await device.ctx.files.read(firstBody.pack.file);
  expect(bytes).toBeDefined();

  device.tick(5000);
  await unwrapOutcome(model.commands.seal.run({ event: EVENT, ...{ title: "现场讨论（修订）", about: "更新后的说明" } }));
  expect(device.records("live/report")).toHaveLength(1);
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论（修订）", about: "更新后的说明" });

  expect(now(model).ai).toBe(false);
  expect(roomOf(model)).toMatchObject({ view: null, heard: "off", pending: 0 });
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  await model.poll(EVENT);
  expect(device.calls).toEqual([]);
});

const ANSWER = {
  views: [
    { name: "先问题", say: "先把问题讲清楚", of: [1, 3] },
    { name: "一个人", say: "只有一个人这么想", of: [2] },
    { name: "先方案", say: "直接给方案", of: [2, 4] },
  ],
  skip: [5],
  agree: 6,
};

test("the host's device summarises the room once four people have spoken, up to the views their number allows, and signs it; every device draws it; others only read", async () => {
  const asked: { messages: unknown; json: unknown }[] = [];
  const device = start(live, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST, ...VOICES],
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
  device.seed(GUEST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  checkIn(device, GUEST);
  voices(device);
  const [G2 = "", G3 = "", G4 = ""] = VOICES;
  device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 6000, body: { event: EVENT, text: "先讲问题" } });
  device.seed(G2, { type: "live/say", key: "s2", to: CITY, at: NOW - 5000, body: { event: EVENT, text: "再讲方案" } });
  device.seed(G3, { type: "live/say", key: "s3", to: CITY, at: NOW - 4000, body: { event: EVENT, text: "问题要先讲清" } });
  device.seed(G2, { type: "live/say", key: "s5", to: CITY, at: NOW - 2000, body: { event: EVENT, text: "几点散场？" } });
  device.seed(HOST, { type: "live/say", key: "s6", to: CITY, at: NOW - 1000, body: { event: EVENT, text: "问题和方案\n都要" } });
  await device.settle();
  expect(roomOf(model).voices).toBe(3);
  await model.poll(EVENT);
  expect(asked).toHaveLength(0);
  device.seed(G4, { type: "live/say", key: "s4", to: CITY, at: NOW - 3000, body: { event: EVENT, text: "方案最重要" } });
  await device.settle();
  expect(roomOf(model).voices).toBe(4);
  const e = now(model).events.get(EVENT);
  expect(e).toMatchObject({ tz: "Asia/Bangkok", scope: "polis", hosts: [HOST] });
  expect(e?.mods).toEqual(expect.arrayContaining(["did:zu:mod", HOST]));

  expect(now(model).ai).toBe(true);
  expect(roomOf(model)).toMatchObject({ heard: "idle", pending: 6 });
  device.tick(20_000);
  await model.poll(EVENT);
  expect(asked).toHaveLength(1);
  const [system, user] = (asked[0]?.messages ?? []) as { role: string; content: string }[];
  expect(system?.role).toBe("system");
  expect(system?.content.startsWith("你归纳一场活动里大家写下的想法。")).toBe(true);
  expect(system?.content).toContain("最多 2 种");
  expect(user?.content).toBe(
    "这一场活动：圆桌\n想法（共 6 条）：\n1 | 0 | P1 | 先讲问题\n2 | 0 | P2 | 再讲方案\n3 | 0 | P3 | 问题要先讲清\n4 | 0 | P4 | 方案最重要\n5 | 0 | P2 | 几点散场？\n6 | 0 | 发起人 | 问题和方案 都要",
  );
  expect(asked[0]?.json).toBe(true);

  const tails = [`${GUEST}~s1`, `${G2}~s2`, `${G3}~s3`, `${G4}~s4`, `${G2}~s5`, `${HOST}~s6`].map((id) => id.slice(-8));
  expect(roomOf(model).view).toMatchObject({
    t: NOW + 20_000,
    n: 6,
    agree: tails[5],
    off: [tails[4]],
    views: [
      { id: 0, name: "先问题", say: "先把问题讲清楚", slot: 0, of: [tails[0], tails[2]] },
      { id: 1, name: "先方案", say: "直接给方案", slot: 1, of: [tails[1], tails[3]] },
    ],
  });
  expect(roomOf(model).views.map((v) => [v.name, v.says.map((x) => x.text)])).toEqual([
    ["先问题", ["先讲问题", "问题要先讲清"]],
    ["先方案", ["再讲方案", "方案最重要"]],
  ]);
  expect(roomOf(model).off.map((x) => x.text)).toEqual(["几点散场？"]);
  expect(roomOf(model).loose).toEqual([]);
  expect(roomOf(model).agree).toBeNull();
  expect(device.records("live/view")).toHaveLength(1);
  expect(roomOf(model).pending).toBe(0);
  device.tick(30_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(asked).toHaveLength(1);

  device.as(GUEST, []);
  device.seed(GUEST, { type: "live/say", key: "s4", to: CITY, body: { event: EVENT, text: "第四条" } });
  device.seed(GUEST, { type: "live/say", key: "s5", to: CITY, body: { event: EVENT, text: "第五条" } });
  device.seed(GUEST, { type: "live/say", key: "s6", to: CITY, body: { event: EVENT, text: "第六条" } });
  await arrive(device);
  expect(roomOf(model).view?.n).toBe(6);
  expect(roomOf(model).pending).toBe(3);
  device.tick(60_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(asked).toHaveLength(1);
  device.seed(GUEST, { type: "live/view", key: EVENT, to: CITY, body: { event: EVENT, t: NOW + 999_999, n: 9, views: [] } });
  await arrive(device);
  expect(roomOf(model).view?.n).toBe(6);

  device.as(HOST, ["coordinator"]);
  await unwrapOutcome(model.commands.seal.run({ event: EVENT }));
  const [rep] = device.records("live/report");
  expect(rep?.body).toMatchObject({ event: EVENT, title: "现场讨论", says: 9 });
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
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  await expect(unwrapOutcome(model.commands.seal.run({ event: EVENT }))).rejects.toThrow(REFUSED.closed);
  expect(asked).toEqual([]);
  expect(device.records("live/view")).toEqual([]);
  expect(device.records("live/report")).toEqual([]);
});

test("the city's AI saying no leaves the room as it was; offline, nothing is kept from it", async () => {
  const { device, model } = room(HOST, ["coordinator"], {
    residents: [HOST, GUEST, ...VOICES],
    services: {
      ai: async () => {
        throw failure("full");
      },
    },
  });
  voices(device);
  for (const [k, who] of [GUEST, ...VOICES].entries())
    device.seed(who, { type: "live/say", key: `k${k}`, to: CITY, body: { event: EVENT, text: `第 ${k} 条` } });
  await device.settle();
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(device.calls).toHaveLength(1);
  expect(roomOf(model)).toMatchObject({ view: null, heard: "idle" });
  device.tick(30_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(device.calls).toHaveLength(1);
  device.online(false);
  device.tick(60_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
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
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: false }));
  expect(roomOf(model).heard).toBe("off");
});

test("with no way to the city, a thought is kept on the device and shown as not yet sent", async () => {
  const { device, model } = room(GUEST, [], { offline: true });
  await device.settle();
  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "断网时写的" }));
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
  await expect(unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: ref(GUEST, "s1"), on: true }))).rejects.toMatchObject({
    code: "forbidden",
  });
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
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "再加一条" }))).rejects.toThrow(REFUSED.off);
  await expect(unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: ref(GUEST, "s1"), on: true }))).rejects.toThrow(REFUSED.off);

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
  await expect(unwrapOutcome(model.commands.draftAbout.run({ event: EVENT }))).rejects.toThrow(REFUSED.noAi);

  await unwrapOutcome(model.commands.seal.run({ event: EVENT, ...{ title: "现场讨论", about: "人工写的说明" } }));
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
  await unwrapOutcome(model.commands.seal.run({ event: EVENT, ...{ title: "现场讨论", about: "开着时封存的" } }));
  await arrive(device);
  expect(device.records("live/report")).toHaveLength(1);

  device.seed(HOST, capability(NOW - 1000, false));
  await arrive(device);
  expect(now(model).events.get(EVENT)?.live).toBeUndefined();
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论", about: "开着时封存的" });

  await model.poll(EVENT);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  await expect(unwrapOutcome(model.commands.seal.run({ event: EVENT, ...{ title: "关了以后", about: "" } }))).rejects.toThrow(REFUSED.off);
  await expect(unwrapOutcome(model.commands.draftAbout.run({ event: EVENT }))).rejects.toThrow(REFUSED.off);
  device.online(false);
  await expect(unwrapOutcome(model.commands.seal.run({ event: EVENT, ...{ title: "断网也不行", about: "" } }))).rejects.toThrow(
    REFUSED.off,
  );
  expect(asked).toEqual([]);
  expect(device.records("live/view")).toEqual([]);
  expect(device.records("live/report")).toHaveLength(1);
  expect(roomOf(model).report).toMatchObject({ title: "现场讨论", about: "开着时封存的" });
});

const say = (key: string, at: number, text: string, event = EVENT) => ({
  type: "live/say",
  key,
  to: CITY,
  at,
  body: { event, text },
});

test("the room's flow is its open thoughts oldest first; a hidden one is not in it", async () => {
  const { device, model } = room();
  device.seed(GUEST, say("b", NOW - 20_000, "第二条"));
  device.seed(GUEST, say("a", NOW - 30_000, "第一条"));
  device.seed(HOST, say("c", NOW - 10_000, "第三条"));
  device.seed(GUEST, say("d", NOW - 5_000, "被隐藏的"));
  device.seed(HOST, { type: "live/hide", key: ref(GUEST, "d"), to: CITY, body: {} });
  await device.settle();
  const r = roomOf(model);
  expect(r.flow.map((x) => x.text)).toEqual(["第一条", "第二条", "第三条"]);
  expect(r.open.map((x) => x.text)).toEqual(["第三条", "第二条", "第一条"]);
  expect(r.flow.find((x) => x.by === HOST)?.own).toBe(false);
  expect(r.flow.find((x) => x.by === GUEST)?.own).toBe(true);
});

test("a thought from another device comes to the foot of the flow, and those already there stay the same objects", async () => {
  const { device, model } = room(GUEST, []);
  device.seed(HOST, say("a", NOW - 30_000, "开场"));
  device.seed(GUEST, say("b", NOW - 20_000, "第一句"));
  await device.settle();
  const before = roomOf(model).flow;

  device.seed(HOST, say("c", NOW - 1_000, "刚到的"));
  await arrive(device);
  const after = roomOf(model).flow;
  expect(after.map((x) => x.text)).toEqual(["开场", "第一句", "刚到的"]);
  expect(after[0]).toBe(before[0]);
  expect(after[1]).toBe(before[1]);

  device.seed(HOST, say("late", NOW - 25_000, "断网时写、晚到的"));
  await arrive(device);
  const late = roomOf(model).flow;
  expect(late.map((x) => x.text)).toEqual(["开场", "断网时写、晚到的", "第一句", "刚到的"]);
  expect(late[0]).toBe(before[0]);
  expect(late[3]).toBe(after[2]);
});

test("offline, someone who has not yet written or liked in the room reads its most liked thoughts first, and no longer once they write or like", async () => {
  for (const act of ["say", "like"] as const) {
    const { device, model } = room(GUEST, [], { offline: true });
    voices(device);
    const [g2 = "", g3 = "", g4 = ""] = VOICES;
    device.seed(HOST, say("a", NOW - 40_000, "开场"));
    device.seed(g2, say("b", NOW - 30_000, "先讲问题"));
    device.seed(g3, say("c", NOW - 20_000, "多留提问"));
    device.seed(g4, say("d", NOW - 10_000, "被隐藏的"));
    device.seed(g4, say("e", NOW - 5_000, "最新的"));
    device.seed(g3, { type: "live/lean", key: ref(g2, "b"), to: CITY, body: {} });
    device.seed(g4, { type: "live/lean", key: ref(g2, "b"), to: CITY, body: {} });
    device.seed(g2, { type: "live/lean", key: ref(g3, "c"), to: CITY, body: {} });
    device.seed(HOST, { type: "live/hide", key: ref(g4, "d"), to: CITY, body: {} });
    await device.settle();
    expect(roomOf(model).primer.map((x) => [x.text, x.ups])).toEqual([
      ["先讲问题", 2],
      ["多留提问", 1],
      ["最新的", 0],
    ]);
    if (act === "say") await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "断网时第一次写" }));
    else await unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: ref(HOST, "a"), on: true }));
    expect(roomOf(model).primer).toEqual([]);
  }
});

test("offline, a thought is in the flow at once, not yet sent, and keeps its place once the city has it", async () => {
  const { device, model } = room(GUEST, [], { offline: true });
  device.seed(HOST, say("a", NOW - 30_000, "开场"));
  await device.settle();
  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "断网时写的" }));
  expect(roomOf(model).flow.map((x) => [x.text, x.pending])).toEqual([
    ["开场", false],
    ["断网时写的", true],
  ]);
  const mine = roomOf(model).flow[1];
  device.seed(HOST, say("b", NOW + 60_000, "之后的"));
  await arrive(device);
  expect(roomOf(model).flow.map((x) => [x.text, x.pending])).toEqual([
    ["开场", false],
    ["断网时写的", false],
    ["之后的", false],
  ]);
  expect(roomOf(model).flow[1]?.id).toBe(mine?.id);
});

test("a thought is written only once the event has started, or a host started it early, and until it is over, offline too", async () => {
  const { device, model } = room(GUEST, [], { offline: true });
  const SOON = ref(HOST, "soon");
  device.seed(HOST, {
    type: "ev/event",
    key: "soon",
    to: CITY,
    body: { title: "晚场", start: NOW + HOUR, end: NOW + 2 * HOUR, place: "", about: "", live: true },
  });
  device.seed(GUEST, { type: "ev/join", key: SOON, to: CITY, body: {} });
  device.seed(HOST, { type: "ev/seen", key: `soon~${GUEST}`, to: CITY, body: { who: GUEST, event: SOON, how: "manual" } });
  device.seed(HOST, say("t", NOW - 1000, "预置的话题", SOON));
  await device.settle();
  const topic = roomOf(model, SOON).flow[0];
  if (!topic) throw new Error("the host's topic is not there");
  await expect(unwrapOutcome(model.commands.ask.run({ event: SOON, text: "太早了" }))).rejects.toThrow(REFUSED.early);
  await expect(unwrapOutcome(model.commands.lean.run({ event: SOON, thought: topic.id, on: true }))).rejects.toThrow(REFUSED.earlyLike);

  device.seed(HOST, {
    type: "ev/event",
    key: "soon",
    to: CITY,
    at: NOW + 1,
    body: { title: "晚场", start: NOW + HOUR, end: NOW + 2 * HOUR, place: "", about: "", live: true, state: "live" },
  });
  await device.settle();
  await unwrapOutcome(model.commands.ask.run({ event: SOON, text: "提前开始了" }));
  expect(roomOf(model, SOON).flow.map((x) => x.text)).toEqual(["预置的话题", "提前开始了"]);

  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "正在进行" }));
  const going = roomOf(model).flow.find((x) => x.text === "正在进行");
  if (!going) throw new Error("the thought is not there");
  device.tick(2 * HOUR);
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "散场以后" }))).rejects.toThrow(REFUSED.late);
  await expect(unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: going.id, on: true }))).rejects.toThrow(REFUSED.lateLike);
  expect(
    device
      .records("live/say")
      .filter((r) => r.header.by === GUEST)
      .map((r) => r.body),
  ).toEqual([
    { event: SOON, text: "提前开始了" },
    { event: EVENT, text: "正在进行" },
  ]);
});

test("no one writes in the room before the event starts, its host included", async () => {
  const { device, model } = room(HOST, []);
  const SOON = ref(HOST, "soon");
  device.seed(HOST, {
    type: "ev/event",
    key: "soon",
    to: CITY,
    body: { title: "晚场", start: NOW + 6 * HOUR, end: NOW + 7 * HOUR, place: "", about: "", live: true },
  });
  await device.settle();
  await expect(unwrapOutcome(model.commands.ask.run({ event: SOON, text: "主持人也要等开始", ...{ named: true } }))).rejects.toThrow(
    REFUSED.early,
  );
  device.as(GUEST, []);
  await expect(unwrapOutcome(model.commands.ask.run({ event: SOON, text: "我也想先说", ...{ named: true } }))).rejects.toThrow(
    REFUSED.early,
  );
  expect(device.records("live/say")).toHaveLength(0);
  expect(roomOf(model, SOON).flow).toEqual([]);
});

test("only hosts and those checked in with a sign-up that stands write and like; the room counts no one else's thoughts or likes", async () => {
  const { device, model } = room(GUEST, []);
  const WALKER = "did:zu:walker";
  const PENDING = "did:zu:pending";
  device.seed(HOST, say("h", NOW - 40_000, "开场"));
  device.seed(WALKER, say("w", NOW - 30_000, "没报名也没签到"));
  device.seed(PENDING, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  device.seed(PENDING, say("p", NOW - 20_000, "报了名没签到"));
  device.seed(WALKER, { type: "live/lean", key: ref(HOST, "h"), to: CITY, body: {} });
  device.seed(PENDING, { type: "live/lean", key: ref(HOST, "h"), to: CITY, body: {} });
  device.seed(GUEST, { type: "live/lean", key: ref(HOST, "h"), to: CITY, body: {} });
  await device.settle();
  expect(roomOf(model).flow.map((x) => [x.text, [...x.likes]])).toEqual([["开场", [GUEST]]]);
  expect(roomOf(model).placed.people).toBe(1);

  device.as(PENDING, [], false);
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "我也说一句" }))).rejects.toThrow(REFUSED.writer);
  await expect(unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: ref(HOST, "h"), on: true }))).rejects.toThrow(REFUSED.liker);
  device.office("curator", ["did:zu:curator"]);
  device.as("did:zu:curator", ["curator"]);
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "策展人没签到" }))).rejects.toThrow(REFUSED.writer);

  checkIn(device, PENDING);
  device.as(PENDING, [], false);
  await device.settle();
  expect(roomOf(model).flow.map((x) => x.text)).toEqual(["开场", "报了名没签到"]);
  expect(roomOf(model).flow[0]?.likes.has(PENDING)).toBe(true);
  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "签到以后，外城的人也能写" }));
  expect(roomOf(model).flow.at(-1)?.text).toBe("签到以后，外城的人也能写");
});

test("where the host approves sign-ups, one checked in but not yet approved writes nothing until they are", async () => {
  const device = start(live, { me: GUEST, roles: [], residents: [HOST, GUEST], now: NOW });
  const model = device.model<LiveModel>("live");
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "大厅", about: "", live: true, approve: true, checkin: "host" },
  });
  device.seed(GUEST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  checkIn(device, GUEST);
  await device.settle();
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "还没批准" }))).rejects.toThrow(REFUSED.writer);
  device.seed(HOST, { type: "ev/ok", key: `talk~${GUEST}`, to: CITY, body: { event: EVENT, who: GUEST, ok: true } });
  await arrive(device);
  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "批准了" }));
  expect(roomOf(model).flow.map((x) => x.text)).toEqual(["批准了"]);
});

test("where the event checks no one in, a sign-up that stands is enough to write and like", async () => {
  const device = start(live, { me: GUEST, roles: [], residents: [HOST], now: NOW });
  const model = device.model<LiveModel>("live");
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "大厅", about: "", live: true, checkin: "off" },
  });
  device.seed(HOST, say("h", NOW - 40_000, "开场"));
  device.seed("did:zu:walker", say("w", NOW - 30_000, "没报名"));
  await device.settle();
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "还没报名" }))).rejects.toThrow(REFUSED.writer);
  device.seed(GUEST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  await arrive(device);
  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "报了名就能写" }));
  await unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: ref(HOST, "h"), on: true }));
  expect(roomOf(model).flow.map((x) => [x.text, x.ups])).toEqual([
    ["开场", 1],
    ["报了名就能写", 0],
  ]);
});

test("a room of an event that started before the rule keeps the city's residents' thoughts and lets them write; one that starts after does not", async () => {
  const OLD = RULES_FROM - 2 * HOUR;
  const device = start(live, { me: GUEST, roles: [], residents: [HOST, GUEST], now: OLD + HOUR });
  const model = device.model<LiveModel>("live");
  for (const [key, start] of [
    ["old", OLD],
    ["new", RULES_FROM + HOUR],
  ] as const) {
    device.seed(HOST, {
      type: "ev/event",
      key,
      to: CITY,
      body: { title: key, start, end: start + 2 * HOUR, place: "大厅", about: "", live: true, checkin: "host" },
    });
    device.seed(GUEST, say(`s-${key}`, start + 60_000, `居民在 ${key}`, ref(HOST, key)));
  }
  await device.settle();
  expect(roomOf(model, ref(HOST, "old")).flow.map((x) => x.text)).toEqual(["居民在 old"]);
  expect(roomOf(model, ref(HOST, "new")).flow).toEqual([]);
  await unwrapOutcome(model.commands.ask.run({ event: ref(HOST, "old"), text: "旧房间照旧能写" }));
  expect(roomOf(model, ref(HOST, "old")).flow.at(-1)?.text).toBe("旧房间照旧能写");
});

test("a reply is a thought that names the one it answers: an open thought of the same room, checked where it is written", async () => {
  const { device, model } = room(GUEST, []);
  device.seed(HOST, say("a", NOW - 30_000, "先讲预算"));
  device.seed(HOST, say("b", NOW - 20_000, "被隐藏的"));
  device.seed(HOST, { type: "live/hide", key: ref(HOST, "b"), to: CITY, body: {} });
  device.seed(HOST, {
    type: "ev/event",
    key: "other",
    to: CITY,
    body: { title: "另一场", start: NOW - HOUR, end: NOW + HOUR, place: "", about: "", live: true, checkin: "host" },
  });
  device.seed(HOST, say("c", NOW - 10_000, "另一场的话", ref(HOST, "other")));
  await device.settle();

  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "  我觉得先讲人  ", ...{ re: ref(HOST, "a") } }));
  expect(device.records("live/say").find((r) => r.header.by === GUEST)?.body).toEqual({
    event: EVENT,
    text: "我觉得先讲人",
    re: ref(HOST, "a"),
  });
  expect(roomOf(model).flow.map((x) => [x.text, x.re])).toEqual([
    ["先讲预算", undefined],
    ["我觉得先讲人", ref(HOST, "a")],
  ]);

  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "回应隐藏的", ...{ re: ref(HOST, "b") } }))).rejects.toThrow(
    REFUSED.re,
  );
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "回应别场的", ...{ re: ref(HOST, "c") } }))).rejects.toThrow(
    REFUSED.re,
  );
  await expect(
    unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "回应没有的", ...{ re: ref(HOST, "nothing") } })),
  ).rejects.toThrow(REFUSED.re);
  expect(device.records("live/say").filter((r) => r.header.by === GUEST)).toHaveLength(1);
});

test("a reply read from another device keeps what it answers only when that is a thought of the same room", async () => {
  const { device, model } = room(GUEST, []);
  device.seed(HOST, say("a", NOW - 30_000, "先讲预算"));
  device.seed(HOST, say("x", NOW - 25_000, "别场的", ref(HOST, "other")));
  device.seed(GUEST, { ...say("r1", NOW - 20_000, "回应得上"), body: { event: EVENT, text: "回应得上", re: ref(HOST, "a") } });
  device.seed(GUEST, { ...say("r2", NOW - 10_000, "回应别场"), body: { event: EVENT, text: "回应别场", re: ref(HOST, "x") } });
  await device.settle();
  expect(roomOf(model).flow.map((x) => [x.text, x.re])).toEqual([
    ["先讲预算", undefined],
    ["回应得上", ref(HOST, "a")],
    ["回应别场", undefined],
  ]);
});

test("offline, a reply is written, shown as not yet sent with what it answers, and sent once the city is reached", async () => {
  const { device, model } = room(GUEST, [], { offline: true });
  device.seed(HOST, say("a", NOW - 30_000, "先讲预算"));
  await device.settle();
  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "断网时的不同看法", ...{ re: ref(HOST, "a") } }));
  expect(roomOf(model).flow.map((x) => [x.text, x.re, x.pending])).toEqual([
    ["先讲预算", undefined, false],
    ["断网时的不同看法", ref(HOST, "a"), true],
  ]);
  await arrive(device);
  expect(roomOf(model).flow.map((x) => [x.text, x.re, x.pending])).toEqual([
    ["先讲预算", undefined, false],
    ["断网时的不同看法", ref(HOST, "a"), false],
  ]);
});

test("those who moderate mark a thought as off the point or as a repeat of another in the room; it stays on the timeline; no one else can", async () => {
  const { device, model } = room();
  device.office("curator", ["did:zu:curator"]);
  device.seed(GUEST, say("s1", NOW - 3000, "先讲问题"));
  device.seed(GUEST, say("s2", NOW - 2000, "问题先讲清楚"));
  device.seed(HOST, say("s3", NOW - 1000, "开场"));
  device.seed("did:zu:mallory", { type: "live/mark", key: ref(GUEST, "s2"), to: CITY, body: { as: "off" } });
  await device.settle();
  const one = ref(GUEST, "s1");
  const two = ref(GUEST, "s2");
  const marks = () => device.records("live/mark").map((r) => [r.header.by, r.header.key, r.body]);
  const of = (id: string) => roomOf(model).flow.find((x) => x.id === id);
  expect(of(two)?.mark).toBeUndefined();

  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: one, as: "off" }));
  expect(marks()).toEqual([
    ["did:zu:mallory", two, { as: "off" }],
    [HOST, one, { as: "off" }],
  ]);
  expect(of(one)?.mark).toBe("off");
  expect(roomOf(model).flow.map((x) => x.text)).toEqual(["先讲问题", "问题先讲清楚", "开场"]);
  expect(roomOf(model).off.map((x) => x.id)).toEqual([one]);

  await expect(unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: two, as: "dup" }))).rejects.toThrow(REFUSED.dup);
  await expect(unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: two, as: "dup", of: two }))).rejects.toThrow(REFUSED.dup);
  await expect(
    unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: two, as: "dup", of: ref(GUEST, "elsewhere") })),
  ).rejects.toThrow(REFUSED.dup);
  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: two, as: "dup", of: one }));
  expect(of(two)).toMatchObject({ mark: "dup", dupOf: one });

  await unwrapOutcome(model.commands.unmark.run({ event: EVENT, thought: one }));
  expect(of(one)?.mark).toBeUndefined();
  expect(roomOf(model).off).toEqual([]);

  device.seed("did:zu:curator", { type: "live/mark", key: two, to: CITY, body: { as: "dup", of: one } });
  await arrive(device);
  await expect(unwrapOutcome(model.commands.unmark.run({ event: EVENT, thought: two }))).rejects.toThrow(REFUSED.marked);
  expect(marks().filter(([by]) => by !== "did:zu:mallory")).toEqual([["did:zu:curator", two, { as: "dup", of: one }]]);
  expect(of(two)).toMatchObject({ mark: "dup", dupOf: one });

  device.as(GUEST, []);
  await expect(unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: one, as: "off" }))).rejects.toThrow(REFUSED.host);
  await expect(unwrapOutcome(model.commands.unmark.run({ event: EVENT, thought: two }))).rejects.toThrow(REFUSED.host);
  expect(marks()).toHaveLength(2);
});

test("a repeat that would run in a ring, or names a thought not here, counts as no mark", async () => {
  const { device, model } = room();
  device.seed(GUEST, say("s1", NOW - 3000, "一"));
  device.seed(GUEST, say("s2", NOW - 2000, "二"));
  device.seed(GUEST, say("s3", NOW - 1000, "三"));
  device.seed(HOST, { type: "live/mark", key: ref(GUEST, "s1"), to: CITY, body: { as: "dup", of: ref(GUEST, "s2") } });
  device.seed(HOST, { type: "live/mark", key: ref(GUEST, "s2"), to: CITY, body: { as: "dup", of: ref(GUEST, "s1") } });
  device.seed(HOST, { type: "live/mark", key: ref(GUEST, "s3"), to: CITY, body: { as: "dup", of: ref(GUEST, "gone") } });
  await device.settle();
  expect(roomOf(model).flow.map((x) => [x.text, x.mark])).toEqual([
    ["一", undefined],
    ["二", undefined],
    ["三", undefined],
  ]);
});

test("what is marked is not sent to the city's AI and is no stance toward the four voices; a repeat's writer and likes count with the one it repeats", async () => {
  const G5 = "did:zu:g5";
  const asked: { role: string; content: string }[][] = [];
  const { device, model } = room(HOST, ["coordinator"], {
    residents: [HOST, GUEST, ...VOICES, G5],
    services: {
      ai: async (_call, input) => {
        asked.push(input.messages as { role: string; content: string }[]);
        return {
          text: JSON.stringify({
            views: [
              { name: "先问题", say: "", of: [1, 3] },
              { name: "先方案", say: "", of: [2, 4] },
            ],
            skip: [],
          }),
          model: "m",
          tokens: 10,
          cut: false,
        };
      },
    },
  });
  voices(device);
  device.seed(G5, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  checkIn(device, G5);
  const [G2 = "", G3 = "", G4 = ""] = VOICES;
  device.seed(GUEST, say("s1", NOW - 6000, "先讲问题"));
  device.seed(G2, say("s2", NOW - 5000, "再讲方案"));
  device.seed(G3, say("s3", NOW - 4000, "问题要先讲清"));
  device.seed(G4, say("s4", NOW - 3000, "方案最重要"));
  device.seed(G5, say("s5", NOW - 2000, "我也觉得先讲问题"));
  device.seed(G2, say("s6", NOW - 1000, "今天天气不错"));
  device.seed(G3, { type: "live/lean", key: ref(G5, "s5"), to: CITY, body: {} });
  await device.settle();
  expect(roomOf(model).voices).toBe(5);

  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: ref(G5, "s5"), as: "dup", of: ref(GUEST, "s1") }));
  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: ref(G2, "s6"), as: "off" }));
  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: ref(G4, "s4"), as: "off" }));
  expect(roomOf(model).voices).toBe(3);
  device.tick(20_000);
  await model.poll(EVENT);
  expect(asked).toHaveLength(0);

  await unwrapOutcome(model.commands.unmark.run({ event: EVENT, thought: ref(G4, "s4") }));
  expect(roomOf(model).voices).toBe(4);
  device.tick(20_000);
  await model.poll(EVENT);
  expect(asked).toHaveLength(1);
  expect(asked[0]?.[1]?.content).toBe(
    "这一场活动：圆桌\n想法（共 4 条）：\n1 | 2 | P1 | 先讲问题\n2 | 0 | P2 | 再讲方案\n3 | 0 | P3 | 问题要先讲清\n4 | 0 | P4 | 方案最重要",
  );
  const r = roomOf(model);
  expect(r.views.map((v) => [v.name, v.n, v.says.map((x) => x.text)])).toEqual([
    ["先问题", 3, ["先讲问题", "问题要先讲清"]],
    ["先方案", 2, ["再讲方案", "方案最重要"]],
  ]);
  expect(r.placed.of.get(G5)).toBe(r.views[0]?.id);
  expect(r.off.map((x) => x.text)).toEqual(["今天天气不错"]);
  expect(r.loose).toEqual([]);
  expect(r.flow).toHaveLength(6);
});

test("offline, a host marks a thought and unmarks it; the room shows it at once and the city has the mark once back", async () => {
  const { device, model } = room(HOST, [], { offline: true });
  device.seed(GUEST, say("s1", NOW - 2000, "先讲问题"));
  device.seed(GUEST, say("s2", NOW - 1000, "问题先讲"));
  await device.settle();
  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: ref(GUEST, "s2"), as: "dup", of: ref(GUEST, "s1") }));
  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: ref(GUEST, "s1"), as: "off" }));
  expect(roomOf(model).flow.map((x) => x.mark)).toEqual(["off", "dup"]);
  await unwrapOutcome(model.commands.unmark.run({ event: EVENT, thought: ref(GUEST, "s1") }));
  expect(roomOf(model).flow.map((x) => x.mark)).toEqual([undefined, "dup"]);
  await arrive(device);
  expect(device.records("live/mark").map((r) => [r.header.key, r.body])).toEqual([[ref(GUEST, "s2"), { as: "dup", of: ref(GUEST, "s1") }]]);
  expect(roomOf(model).flow.map((x) => x.mark)).toEqual([undefined, "dup"]);
});

type Said = { role: string; content: string }[];
const told = (o: unknown) => ({ text: JSON.stringify(o), model: "m", tokens: 10, cut: false });
const kindOf = (m: Said): string => {
  const head = m[0]?.content ?? "";
  return head.startsWith("你归纳") ? "whole" : head.startsWith("你把") ? "sort" : head.startsWith("你从") ? "learn" : "";
};
const MORE = ["did:zu:g5", "did:zu:g6"];

function crowd(answers: Record<string, () => unknown>, options: Parameters<typeof start>[1] = {}) {
  const asked: Said[] = [];
  const { device, model } = room(HOST, ["coordinator"], {
    residents: [HOST, GUEST, ...VOICES, ...MORE],
    services: {
      ai: async (_call, input) => {
        const m = input.messages as Said;
        asked.push(m);
        return told(answers[kindOf(m)]?.());
      },
    },
    ...options,
  });
  voices(device);
  for (const who of MORE) {
    device.seed(who, { type: "ev/join", key: EVENT, to: CITY, body: {} });
    checkIn(device, who);
  }
  const [G2 = "", G3 = "", G4 = ""] = VOICES;
  device.seed(GUEST, say("s1", NOW - 6000, "先讲问题"));
  device.seed(G2, say("s2", NOW - 5000, "再讲方案"));
  device.seed(G3, say("s3", NOW - 4000, "问题要先讲清"));
  device.seed(G4, say("s4", NOW - 3000, "方案最重要"));
  return { device, model, asked, kinds: () => asked.map(kindOf) };
}

const ONE_VIEW = { views: [{ name: "先问题", say: "先把问题讲清楚", of: [1, 3] }], skip: [] };
const TWO_VIEWS = {
  views: [
    { name: "先问题", say: "先把问题讲清楚", of: [1, 3] },
    { name: "先方案", say: "直接给方案", of: [2, 4] },
  ],
  skip: [],
};
const tailOf = (who: string, key: string): string => ref(who, key).slice(-8);

test("after the first summary new thoughts are only sorted into its views, the old staying where they were; enough left fitting none teach the room a new view", async () => {
  const [G5 = "", G6 = ""] = MORE;
  const [G2 = "", G3 = "", G4 = ""] = VOICES;
  const { device, model, asked, kinds } = crowd({
    whole: () => ONE_VIEW,
    sort: () => ({ views: [{ id: 0, of: [1] }], skip: [3] }),
    learn: () => ({
      views: [
        { name: "先问题", say: "", of: [1, 2] },
        { name: "先方案", say: "直接给方案", of: [1, 2, 3] },
      ],
    }),
  });
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole"]);
  expect(roomOf(model).view).toMatchObject({
    views: [{ id: 0, name: "先问题", slot: 0, of: [tailOf(GUEST, "s1"), tailOf(G3, "s3")] }],
    loose: [tailOf(G2, "s2"), tailOf(G4, "s4")],
    full: NOW + 20_000,
    most: 2,
  });

  device.seed(G5, say("s5", NOW + 21_000, "问题没讲清就别谈方案"));
  device.seed(G6, say("s6", NOW + 22_000, "方案要先拿出来"));
  device.seed(G2, say("s7", NOW + 23_000, "几点散场？"));
  device.seed(G6, { ...say("s8", NOW + 24_000, "不同意，先讲清"), body: { event: EVENT, text: "不同意，先讲清", re: ref(G5, "s5") } });
  device.seed(G4, say("s9", NOW + 25_000, "广告"));
  await device.settle();
  await unwrapOutcome(model.commands.mark.run({ event: EVENT, thought: ref(G4, "s9"), as: "off" }));
  device.tick(20_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "sort", "learn"]);
  expect(asked[1]?.[1]?.content).toBe(
    [
      "这一场活动：圆桌",
      "已有的观点：",
      "0 | 先问题 | 先把问题讲清楚",
      "  · 先讲问题",
      "  · 问题要先讲清",
      "新想法（共 4 条）：",
      "1 | 0 | P1 | 问题没讲清就别谈方案",
      "2 | 0 | P2 | 方案要先拿出来",
      "3 | 0 | P3 | 几点散场？",
      "4 | 0 | P2 | （回应第 1 条）不同意，先讲清",
    ].join("\n"),
  );
  expect(asked[2]?.[0]?.content).toContain("最多 1 种");
  expect(asked[2]?.[1]?.content).toBe(
    "这一场活动：圆桌\n已有的观点：\n先问题 | 先把问题讲清楚\n还没归类的想法（共 4 条）：\n1 | 0 | P1 | 再讲方案\n2 | 0 | P2 | 方案最重要\n3 | 0 | P3 | 方案要先拿出来\n4 | 0 | P3 | （回应：问题没讲清就别谈方案）不同意，先讲清",
  );
  const view = roomOf(model).view;
  expect(view).toMatchObject({
    views: [
      { id: 0, name: "先问题", slot: 0, of: [tailOf(GUEST, "s1"), tailOf(G3, "s3"), tailOf(G5, "s5")] },
      { id: 1, name: "先方案", say: "直接给方案", slot: 1, of: [tailOf(G2, "s2"), tailOf(G4, "s4"), tailOf(G6, "s6")] },
    ],
    off: [tailOf(G2, "s7")],
    loose: [tailOf(G6, "s8")],
    full: NOW + 20_000,
    most: 2,
  });
  expect(device.records("live/view")).toHaveLength(1);
  expect(roomOf(model).loose.map((x) => x.text)).toEqual(["不同意，先讲清"]);
  expect(roomOf(model).off.map((x) => x.text)).toEqual(["广告", "几点散场？"]);
});

test("too few thoughts fitting none teach nothing; a room taught nothing is not asked again until more fit none", async () => {
  const [G5 = "", G6 = ""] = MORE;
  const [G2 = "", , G4 = ""] = VOICES;
  const { device, model, kinds } = crowd({
    whole: () => ({ views: [{ name: "先问题", say: "先把问题讲清楚", of: [1, 2, 3, 5] }], skip: [4, 6] }),
    sort: () => ({ views: [], skip: [] }),
    learn: () => ({ views: [] }),
  });
  device.seed(G2, say("s0", NOW - 8000, "问题要先摆出来"));
  device.seed(G4, say("s00", NOW - 7000, "先把问题列清楚"));
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  device.seed(G5, say("s5", NOW + 21_000, "我想先试点"));
  device.seed(G6, say("s6", NOW + 22_000, "试点也行"));
  await device.settle();
  device.tick(60_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(kinds()).toEqual(["whole", "sort"]);
  expect(roomOf(model).view?.loose).toHaveLength(2);
  device.seed(G5, say("s7", NOW + 81_000, "小范围先做"));
  await device.settle();
  device.tick(60_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(kinds()).toEqual(["whole", "sort", "sort", "learn"]);
  expect(roomOf(model).view?.views.map((v) => [v.id, v.slot, v.of.length])).toEqual([[0, 0, 4]]);
  device.tick(60_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(kinds()).toHaveLength(4);
  device.seed(G6, say("s8", NOW + 201_000, "先找一个班试"));
  await device.settle();
  device.tick(60_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(kinds()).toEqual(["whole", "sort", "sort", "learn", "sort", "learn"]);
});

test("the whole room is regrouped when the views allowed grow and ten minutes after the last regrouping; at the event's end once more, and then it is settled", async () => {
  const [G5 = "", G6 = ""] = MORE;
  const { device, model, kinds } = crowd({ whole: () => TWO_VIEWS, sort: () => ({ views: [{ id: 1, of: [1, 2, 3] }], skip: [] }) });
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  device.seed(GUEST, say("s5", NOW + 21_000, "方案一"));
  device.seed(G5, say("s6", NOW + 22_000, "方案二"));
  device.seed(G6, say("s7", NOW + 23_000, "方案三"));
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "sort"]);
  device.seed(GUEST, say("s8", NOW + 45_000, "方案四"));
  device.seed(G5, say("s9", NOW + 46_000, "方案五"));
  device.seed(G6, say("sa", NOW + 47_000, "方案六"));
  await device.settle();
  device.tick(10 * 60_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "sort", "whole"]);
  expect(roomOf(model).view?.full).toBe(roomOf(model).view?.t);

  device.seed(GUEST, say("sb", NOW + 700_000, "再补一句"));
  device.seed(G5, say("sc", NOW + 701_000, "再补两句"));
  device.seed(G6, say("sd", NOW + 702_000, "再补三句"));
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "sort", "whole", "sort"]);

  device.tick(HOUR);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "sort", "whole", "sort", "whole"]);
  const view = roomOf(model).view;
  expect(view?.t).toBeGreaterThan(NOW + HOUR);
  device.seed(G5, say("se", NOW + HOUR - 1000, "断网时写、散场后才到"));
  await device.settle();
  device.tick(60_000);
  await model.poll(EVENT);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(kinds()).toHaveLength(5);
  expect(roomOf(model).view).toEqual(view);
});

test("the views allowed growing regroups the whole room rather than sorting", async () => {
  const people = ["did:zu:g7", "did:zu:g8", "did:zu:g9", "did:zu:ga"];
  const { device, model, kinds } = crowd(
    { whole: () => TWO_VIEWS, sort: () => ({ views: [], skip: [] }) },
    { residents: [HOST, GUEST, ...VOICES, ...MORE, ...people] },
  );
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  expect(roomOf(model).view?.most).toBe(2);
  for (const [i, who] of people.entries()) {
    device.seed(who, { type: "ev/join", key: EVENT, to: CITY, body: {} });
    checkIn(device, who);
    device.seed(who, say(`p${i}`, NOW + 21_000 + i, `第 ${i} 位的看法`));
  }
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "whole"]);
  expect(roomOf(model).view?.most).toBe(3);
});

test("offline the city's AI sorts nothing and the room stays as it was; back on line the new thoughts are sorted", async () => {
  const [G5 = "", G6 = ""] = MORE;
  const { device, model, kinds } = crowd({ whole: () => TWO_VIEWS, sort: () => ({ views: [{ id: 0, of: [1, 2, 3] }], skip: [] }) });
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  const before = roomOf(model).view;
  device.online(false);
  device.seed(GUEST, say("s5", NOW + 21_000, "一"));
  device.seed(G5, say("s6", NOW + 22_000, "二"));
  device.seed(G6, say("s7", NOW + 23_000, "三"));
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole"]);
  expect(roomOf(model).view).toEqual(before);
  expect(roomOf(model).views.map((v) => v.says.length)).toEqual([2, 2]);
  await arrive(device);
  device.tick(60_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "sort"]);
  expect(roomOf(model).views.map((v) => v.says.length)).toEqual([5, 2]);
});

test("a sorting answer that cannot be read keeps the room as it was and has it regrouped whole next time", async () => {
  const [G5 = "", G6 = ""] = MORE;
  const { device, model, kinds } = crowd({ whole: () => TWO_VIEWS, sort: () => "不是 json" });
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  const before = roomOf(model).view;
  device.seed(GUEST, say("s5", NOW + 21_000, "一"));
  device.seed(G5, say("s6", NOW + 22_000, "二"));
  device.seed(G6, say("s7", NOW + 23_000, "三"));
  await device.settle();
  device.tick(20_000);
  await model.poll(EVENT);
  expect(kinds()).toEqual(["whole", "sort"]);
  expect(roomOf(model).view).toEqual(before);
  device.tick(60_000);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(kinds()).toEqual(["whole", "sort", "whole"]);
});

test("the offline projection collapses runs of line breaks in a thought", async () => {
  const { device, model } = room();
  device.online(false);
  device.seed(GUEST, say("lines", NOW - 1000, "第一段\r\n\r\n\r\n第二段\n\n\n\n第三段"));
  await device.settle();
  expect(roomOf(model).open[0]?.text).toBe("第一段\n\n第二段\n\n第三段");
});

test("blind-signature anonymity: defaults to anonymous via POPRF pass, optional named stays direct, likes stay anonymous", async () => {
  const serverKeys = blindKeyPair();
  let issuedCount = 0;
  let deviceRef: Device | undefined;
  const { device, model } = room(GUEST, [], {
    services: {
      live: async (call, input) => {
        if (call === "key") return { pk: serverKeys.publicKey };
        if (call === "issue") {
          issuedCount += 1;
          const ev = input.event as string;
          const blinded = input.blinded as Uint8Array;
          const out = blindIssue(ev, serverKeys.secretKey, blinded);
          return { evaluated: out.evaluated, proof: out.proof, pk: serverKeys.publicKey };
        }
        if (call === "say") {
          const ev = input.event as string;
          const key = input.key as string;
          const text = input.text as string;
          const pub = input.pub as Uint8Array;
          const token = input.token as Uint8Array;
          const sig = input.sig as Uint8Array;
          expect(blindVerify(ev, serverKeys.secretKey, pub, token)).toBe(true);
          expect(verify(pub, encode({ $type: "live/anon-say", event: ev, key, text }), sig)).toBe(true);
          const seat = toMultikey(pub);
          deviceRef?.seed(CITY, { type: "live/say", key, to: CITY, body: { event: ev, text, anon: true, seat } });
          return { ref: ref(CITY, key), key };
        }
        if (call === "like") {
          const ev = input.event as string;
          const thought = input.thought as string;
          const on = input.on as boolean;
          const at = Number(input.at);
          const pub = input.pub as Uint8Array;
          const token = input.token as Uint8Array;
          const sig = input.sig as Uint8Array;
          expect(blindVerify(ev, serverKeys.secretKey, pub, token)).toBe(true);
          expect(verify(pub, encode({ $type: "live/anon-lean", event: ev, thought, on, at }), sig)).toBe(true);
          const seat = toMultikey(pub);
          const body: ValueMap = on ? { event: ev, thought, seat, at } : { event: ev, thought, seat, at, off: true };
          deviceRef?.seed(CITY, { type: "live/lean", key: `${thought}:${seat}`, to: CITY, body });
          return { ok: true };
        }
        throw failure("none");
      },
    },
  });
  deviceRef = device;
  await device.settle();
  expect(now(model).anon).toBe(true);

  await model.prepare?.(EVENT);
  expect(issuedCount).toBe(1);
  const mySeat = roomOf(model).mySeat;
  expect(mySeat).toMatch(/^z6Mk/);

  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "默认匿名想法" }));
  await arrive(device);
  expect(issuedCount).toBe(1);
  const anonThought = roomOf(model).open.find((x) => x.text === "默认匿名想法");
  expect(anonThought).toMatchObject({ anon: true, mine: true, by: mySeat });
  expect(anonThought?.id.startsWith(`${CITY}~`)).toBe(true);
  expect(device.records("live/say").filter((r) => r.header.by === GUEST)).toHaveLength(0);

  await unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "可选署名想法", ...{ named: true } }));
  await arrive(device);
  const namedThought = roomOf(model).open.find((x) => x.text === "可选署名想法");
  expect(namedThought).toMatchObject({ anon: false, mine: true, by: GUEST });

  device.seed(HOST, { type: "live/say", key: "h-seed", to: CITY, body: { event: EVENT, text: "会前引子", seed: true } });
  await arrive(device);
  const hostThought = roomOf(model).open.find((x) => x.text === "会前引子");
  expect(hostThought).toMatchObject({ anon: false, own: false, mine: false, by: HOST });
  expect(hostThought).not.toHaveProperty("seed");
  if (!hostThought || !mySeat) throw new Error("missing thought or seat");

  await unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: hostThought.id, on: true }));
  await arrive(device);
  expect(
    roomOf(model)
      .open.find((x) => x.id === hostThought.id)
      ?.likes.has(mySeat),
  ).toBe(true);
  expect(roomOf(model).placed.mine).toBe("u");

  await unwrapOutcome(model.commands.lean.run({ event: EVENT, thought: hostThought.id, on: false }));
  await arrive(device);
  expect(
    roomOf(model)
      .open.find((x) => x.id === hostThought.id)
      ?.likes.has(mySeat),
  ).toBe(false);
});

test("requesting anonymous posting explicitly when svc.live is absent fails with REFUSED.noAnon", async () => {
  const { device, model } = room(GUEST, []);
  await device.settle();
  expect(now(model).anon).toBe(false);
  await expect(unwrapOutcome(model.commands.ask.run({ event: EVENT, text: "必须匿名", ...{ named: false } }))).rejects.toThrow(
    REFUSED.noAnon,
  );
});
