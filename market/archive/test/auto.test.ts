import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { itemsOf, personRows, poolOf, rowOf, searchItems } from "../src/client/lib/shelf.ts";
import { countsOf, wallOf } from "../src/client/lib/wall.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, Chan } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const COORD = "did:zu:coord";
const GOING = "did:zu:going";
const VISITOR = "did:zu:visitor";
const residents = [HOST, ADA, BOB, COORD];
const now = Date.UTC(2026, 10, 18, 12, 0);
const event = { title: "开幕夜", start: now - 86_400_000, end: now - 80_000_000, place: "广场", about: "" };
const EVENT = idOf(`${HOST}~e1`);

function open(me: string, roles: ("coordinator" | "curator")[] = [], options: { offline?: boolean; resident?: boolean } = {}) {
  const device = start(archive, { me, roles, residents, now, ...options });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "e1", to: CITY, at: now - 100_000_000, body: event });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  const model = driveArchive(device.model<ArchiveModel>("archive"));
  const world = (): Archive => model.sources.archive.getSnapshot();
  const read = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return world();
  };
  const listed = (by: string, key: string, body: object, at = now - 100_000_000): string => {
    device.seed(by, { type: "ev/event", key, to: CITY, at, body: { ...event, ...body } });
    return idOf(`${by}~${key}`);
  };
  const review = (ref: string, ok: boolean): void =>
    device.seed(COORD, { type: "ev/review", key: ref, to: CITY, at: now - 99_000_000, body: { ok } });
  return { device, model, world, read, listed, review };
}

const chanOf = (w: Archive, id: string): Chan => {
  const c = w.chans.get(id);
  if (!c) throw new Error(`no channel ${id}`);
  return c;
};
const listOf = (w: Archive, id: string): string[] => chanOf(w, id).list.flatMap((x) => (x.block ? [x.block] : []));
const seenIn = (w: Archive, id: string): string[] => itemsOf(w, chanOf(w, id)).map((b) => b.id);

test("a topic's creator has it collect an event: the event's materials stand on its wall, each at the time it was put into the event", async () => {
  const { device, model, world, read, listed } = open(ADA);
  const OTHER = listed(HOST, "e2", { title: "读书会" });
  await read();
  const first = await model.addItem(EVENT, { kind: "text", body: "开幕夜笔记" });
  device.tick(1_000);
  const elsewhere = await model.addItem(OTHER, { kind: "text", body: "读书会笔记" });
  device.tick(1_000);
  const topic = await model.newChannel("开幕夜合集");
  device.tick(1_000);
  const byHand = await model.addItem(topic, { kind: "text", body: "手放的" });
  device.tick(1_000);

  await model.autoCollect(topic, [EVENT], []);
  expect(device.records("arc/auto").map((r) => [r.header.key, r.body])).toEqual([
    [chanOf(world(), topic).ref, { events: [`${HOST}~e1`], tags: [] }],
  ]);
  let w = world();
  expect(chanOf(w, topic).auto).toEqual({ events: [EVENT], tags: [] });
  expect(listOf(w, topic)).toEqual([byHand, first]);
  const conn = chanOf(w, topic).list.find((x) => x.block === first);
  expect(conn).toEqual({ chan: topic, block: first, by: ADA, at: w.blocks.get(first)?.at, own: false, auto: true });
  expect(listOf(w, topic)).not.toContain(elsewhere);
  expect(w.blocks.get(first)?.event).toBe(EVENT);
  expect(listOf(w, EVENT)).toEqual([first]);

  device.tick(1_000);
  const later = await model.addItem(EVENT, { kind: "text", body: "开幕夜补记" });
  w = world();
  expect(listOf(w, topic)).toEqual([later, byHand, first]);
  expect(chanOf(w, topic).updated).toBe(w.blocks.get(later)?.at);

  await model.autoCollect(topic, [], []);
  w = world();
  expect(chanOf(w, topic).auto).toBeUndefined();
  expect(listOf(w, topic)).toEqual([byHand]);
  expect((await read()).chans.get(topic)?.list.map((x) => x.block)).toEqual([byHand]);
});

test("collecting by tag takes in the city's events on its calendar with that tag, later ones and later materials too; never a cancelled or declined one, nor a visitor's still waiting for review", async () => {
  const { device, model, world, read, listed, review } = open(ADA);
  const TAGGED = listed(HOST, "e-tag", { title: "长寿月开幕", tags: ["Longevity", "共居"] });
  const CANCELLED = listed(HOST, "e-off", { title: "取消了", tags: ["longevity"], state: "cancelled" });
  const DECLINED = listed(HOST, "e-no", { title: "没通过", tags: ["longevity"] });
  review(`${HOST}~e-no`, false);
  const AWAY = listed(VISITOR, "e-away", { title: "访客办的", tags: ["longevity"] });
  review(`${VISITOR}~e-away`, true);
  const WAITING = listed(VISITOR, "e-wait", { title: "访客待审的", tags: ["longevity"] });
  let w = await read();
  expect(chanOf(w, CANCELLED).ev).toMatchObject({ review: "ok", state: "cancelled" });
  expect(chanOf(w, DECLINED).ev?.review).toBe("no");
  expect(chanOf(w, AWAY)).toMatchObject({ city: CITY, ev: { review: "ok" } });
  expect(chanOf(w, WAITING)).toMatchObject({ city: "", ev: { review: "pending" } });

  const tagged = await model.addItem(TAGGED, { kind: "text", body: "开幕" });
  device.tick(1_000);
  const off = await model.addItem(CANCELLED, { kind: "text", body: "取消的" });
  const no = await model.addItem(DECLINED, { kind: "text", body: "没通过的" });
  const away = await model.addItem(AWAY, { kind: "text", body: "访客场的" });
  const plain = await model.addItem(EVENT, { kind: "text", body: "无标签" });
  const waiting = await model.addItem(WAITING, { kind: "text", body: "待审场的" });
  const topic = await model.newChannel("长寿");
  await model.autoCollect(topic, [], [" #longevity ", "LONGEVITY", ""]);
  expect(device.records("arc/auto")[0]?.body).toEqual({ events: [], tags: ["longevity"] });
  w = world();
  expect(chanOf(w, topic).auto).toEqual({ events: [], tags: ["longevity"] });
  expect(listOf(w, topic)).toEqual([away, tagged]);
  for (const id of [off, no, plain, waiting]) expect(listOf(w, topic)).not.toContain(id);

  device.tick(1_000);
  const LATER = listed(HOST, "e-later", { title: "长寿月第二场", tags: ["LONGEVITY"] }, now + 1_000);
  await read();
  device.tick(1_000);
  const laterOne = await model.addItem(LATER, { kind: "text", body: "第二场" });
  device.tick(1_000);
  const more = await model.addItem(TAGGED, { kind: "text", body: "开幕补记" });
  expect(listOf(world(), topic)).toEqual([more, laterOne, away, tagged]);

  await model.autoCollect(topic, [CANCELLED], ["longevity"]);
  const all = listOf(world(), topic);
  expect([all[0], all[1], all[4]]).toEqual([more, laterOne, tagged]);
  expect(new Set(all.slice(2, 4))).toEqual(new Set([off, away]));
});

test("only who may set it decides what a topic collects: a stranger's rule is left out, the action refuses them, and a set takes its coordinators' rule", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const note = await model.addItem(EVENT, { kind: "text", body: "开幕夜笔记" });
  const topic = await model.newChannel("开幕夜合集");
  const ref = chanOf(world(), topic).ref;
  expect(chanOf(world(), topic).may.auto).toBe(true);
  device.seed(BOB, { type: "arc/auto", key: ref, to: CITY, at: now + 5, body: { events: [`${HOST}~e1`], tags: [] } });
  let w = await read();
  expect(chanOf(w, topic).auto).toBeUndefined();
  expect(listOf(w, topic)).toEqual([]);

  device.as(BOB);
  w = await read();
  expect(chanOf(w, topic).may).toEqual({ add: true, file: true });
  await expect(model.autoCollect(topic, [EVENT], [])).rejects.toThrow("You don’t have permission.");
  await expect(model.autoCollect(EVENT, [EVENT], [])).rejects.toThrow("You don’t have permission.");

  device.as(COORD, ["coordinator"]);
  await read();
  await expect(model.autoCollect(topic, [EVENT], [])).rejects.toThrow("You don’t have permission.");
  const set = await model.newChannel("本城精选", true);
  await model.autoCollect(set, [EVENT], []);
  expect(listOf(world(), set)).toEqual([note]);
  const setRef = chanOf(world(), set).ref;
  device.seed(BOB, { type: "arc/auto", key: setRef, to: CITY, at: now + 10_000, body: { events: [], tags: [] } });
  w = await read();
  expect(listOf(w, set)).toEqual([note]);
  expect(chanOf(w, set).may.auto).toBe(true);

  device.as(ADA);
  w = await read();
  expect(chanOf(w, set).may.auto).toBeUndefined();
  await expect(model.autoCollect(set, [], [])).rejects.toThrow("You don’t have permission.");
});

test("the creator takes one collected item out: it stays out of the topic and in its event; put back by hand, it is back", async () => {
  const { device, model, world, read } = open(BOB);
  await read();
  const note = await model.addItem(EVENT, { kind: "text", body: "鲍勃的笔记" });
  const kept = await model.addItem(EVENT, { kind: "text", body: "留着的" });
  device.as(ADA);
  await read();
  const topic = await model.newChannel("开幕夜合集");
  await model.autoCollect(topic, [EVENT], []);
  expect(listOf(world(), topic).sort()).toEqual([note, kept].sort());

  device.as(BOB);
  await read();
  await expect(model.connect(topic, note, false)).rejects.toThrow("You don’t have permission.");
  device.seed(BOB, {
    type: "arc/connect",
    key: "bob-off",
    to: CITY,
    at: now + 50_000,
    body: { chan: chanOf(world(), topic).ref, to: world().blocks.get(note)?.ref ?? "", off: true },
  });
  expect(listOf(await read(), topic)).toContain(note);

  device.as(ADA);
  await read();
  device.tick(100_000);
  await model.connect(topic, note, false);
  let w = world();
  expect(listOf(w, topic)).toEqual([kept]);
  expect(listOf(w, EVENT).sort()).toEqual([note, kept].sort());
  expect(w.blocks.get(note)?.in.map((x) => x.chan)).toEqual([EVENT]);
  expect(w.blocks.get(note)?.event).toBe(EVENT);

  device.tick(1_000);
  await model.connect(topic, note, true);
  w = world();
  expect(listOf(w, topic).sort()).toEqual([note, kept].sort());
  expect(chanOf(w, topic).list.find((x) => x.block === note)).toMatchObject({ by: ADA, own: false });
  expect(chanOf(w, topic).list.find((x) => x.block === note)?.auto).toBeUndefined();

  device.tick(1_000);
  await model.connect(topic, note, false);
  expect(listOf(world(), topic)).toEqual([kept]);
  device.as(BOB);
  await read();
  device.tick(1_000);
  await model.connect(topic, note, true);
  expect(listOf(world(), topic).sort()).toEqual([note, kept].sort());
});

test("what a person could not see on the event stays out of their sight in the topic: private, hidden and waiting materials", async () => {
  const { device, model, world, read } = open(BOB);
  device.seed(GOING, { type: "ev/join", key: `${HOST}~e1`, to: CITY, at: now - 90_000_000, body: {} });
  await read();
  const open_ = await model.addItem(EVENT, { kind: "text", body: "公开的" });
  const mine = await model.addItem(EVENT, { kind: "text", body: "私下的" }, true);
  const hidden = await model.addItem(EVENT, { kind: "text", body: "要藏的" });
  device.seed(GOING, {
    type: "arc/item",
    key: "v1",
    to: CITY,
    at: now + 1,
    body: { kind: "note", title: "访客提交", text: "访客提交", event: `${HOST}~e1` },
  });
  const waiting = idOf(`${GOING}~v1`);
  device.as(HOST);
  await read();
  await model.mark(hidden, "hide");

  device.as(ADA);
  await read();
  const topic = await model.newChannel("开幕夜合集");
  await model.autoCollect(topic, [EVENT], []);
  let w = world();
  expect(listOf(w, topic).sort()).toEqual([open_, mine, hidden, waiting].sort());
  expect(w.blocks.get(waiting)?.waiting).toBe(true);
  expect(seenIn(w, topic)).toEqual([open_]);
  expect(seenIn(w, topic)).toEqual(seenIn(w, EVENT));

  for (const [who, roles] of [
    [BOB, []],
    [HOST, []],
    [COORD, ["coordinator"]],
    [GOING, []],
  ] as const) {
    device.as(who, [...roles]);
    w = await read();
    expect(seenIn(w, topic).sort()).toEqual(seenIn(w, EVENT).sort());
  }
  device.as(COORD, ["coordinator"]);
  expect(seenIn(await read(), topic).sort()).toEqual([open_, mine, hidden, waiting].sort());
});

test("collecting gives no one a say over a material: its author, the event's host and coordinators keep theirs, the topic's creator gets none", async () => {
  const GUEST = "did:zu:guest";
  const STRANGER = "did:zu:stranger";
  const { device, model, world, read } = open(BOB);
  await read();
  const note = await model.addItem(EVENT, { kind: "text", body: "鲍勃的笔记" });
  device.as(ADA);
  const before = (await read()).blocks.get(note);
  const topic = await model.newChannel("开幕夜合集");
  await model.autoCollect(topic, [EVENT], []);
  const after = world().blocks.get(note);
  expect(after?.in.map((x) => x.chan).sort()).toEqual([EVENT, topic].sort());
  expect(after?.may).toEqual(before?.may);
  expect(after?.may).toMatchObject({ hide: false, drop: false, share: false });
  expect(after?.inCity).toBe(before?.inCity);

  device.as(STRANGER, [], false);
  expect((await read()).blocks.get(note)?.may.talk).toBe(false);
  device.as(GUEST, [], false);
  await read();
  const theirs = await model.newChannel("访客的合集");
  expect(chanOf(world(), theirs)).toMatchObject({ city: "", status: "open" });
  await model.autoCollect(theirs, [EVENT], []);
  expect(listOf(world(), theirs)).toEqual([note]);
  device.as(STRANGER, [], false);
  const w = await read();
  expect(chanOf(w, theirs).may.add).toBe(true);
  expect(w.blocks.get(note)?.may.talk).toBe(false);
});

test("the topic's count, its updated time, search and 查看 take the collected materials in", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const topic = await model.newChannel("开幕夜合集");
  device.tick(1_000);
  const note = await model.addItem(EVENT, { kind: "text", body: "身份可以带走" });
  const link = await model.addItem(EVENT, { kind: "link", url: "https://example.org/opening" });
  await model.autoCollect(topic, [EVENT], []);
  const w = world();
  const c = chanOf(w, topic);
  expect(
    rowOf(w, c)
      .items.map((b) => b.id)
      .sort(),
  ).toEqual([note, link].sort());
  expect(c.updated).toBe(Math.max(w.blocks.get(note)?.at ?? 0, w.blocks.get(link)?.at ?? 0));
  expect(countsOf(wallOf(w, c))).toEqual([
    { kind: "link", n: 1 },
    { kind: "text", n: 1 },
  ]);
  const hits = searchItems(poolOf(personRows(w, ADA)), "带走");
  expect(hits.map((h) => [h.block.id, h.chan.id])).toEqual([[note, topic]]);
});

test("set with no way to the city, the rule waits on this device, marked unsent, and the topic takes the event's materials in at once", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const note = await model.addItem(EVENT, { kind: "text", body: "开幕夜笔记" });
  const topic = await model.newChannel("开幕夜合集");
  device.online(false);
  await model.autoCollect(topic, [EVENT], ["共居"]);
  expect(device.records("arc/auto").map((r) => r.pending)).toEqual([true]);
  expect(chanOf(world(), topic).auto).toEqual({ events: [EVENT], tags: ["共居"] });
  expect(listOf(world(), topic)).toEqual([note]);
  device.online(true);
  await device.settle();
  expect(device.records("arc/auto").map((r) => r.pending === true)).toEqual([false]);
  expect(listOf(await read(), topic)).toEqual([note]);
});
