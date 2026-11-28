// 档案馆's model, driven as its interface plugin drives it: the world folded
// from the city's records, with what the person may do to each channel and
// block, read into one source; and actions that decide in themselves who may
// do them. Records are seeded right after the app starts: its first reading
// waits for the city first, so they are there when it reads them.

import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { Prefs } from "../src/records.ts";
import { sha256 } from "../src/sha.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const COORD = "did:zu:coord";
const residents = [HOST, ADA, BOB, COORD];
const now = Date.UTC(2026, 10, 18, 12, 0);
const event = { title: "开幕夜", start: now - 86_400_000, end: now - 80_000_000, place: "广场", about: "" };

function open(me: string, roles: ("coordinator" | "curator")[] = [], options: { offline?: boolean; resident?: boolean } = {}) {
  const device = start(archive, { me, roles, residents, now, ...options });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "e1", to: CITY, at: now - 100_000_000, body: event });
  // A coordinator put it on the calendar.
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  const model = device.model<ArchiveModel>("archive");
  /** The archive as the app holds it now. */
  const world = (): Archive => model.sources.archive.getSnapshot();
  /** Reads the records again, as a change to them would have it: the test device says they changed when it goes online. */
  const read = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return world();
  };
  return { device, model, world, read };
}
// The first reading asks the city as the app comes up, before the test has said who holds which office: each test reads
// once more (read) before it looks.
const EVENT = idOf(`${HOST}~e1`);

test("the app hands one model, under its own name: the archive's page and its block on an event's page draw from it", () => {
  const { device, model } = open(ADA);
  expect(device.allShown().map((s) => s.view)).toEqual(["archive"]);
  expect(device.shown()?.api).toBe(model);
  // Before anything is read: nothing to show.
  expect(model.sources.archive.getSnapshot()).toMatchObject({ read: false, chans: new Map(), dests: [] });
});

test("ids are the SHA-256 of a record's ref", () => {
  expect(sha256("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  expect(sha256("档案馆")).toBe("b5b2e23bb1c4648c6dc968761109e58ec2c1e6ef82484f2b147dd8678f1407a3");
});

test("a resident adds a text and a link to the city's event; the event's channel holds them, and says she may add there", async () => {
  const { model, world, read, device } = open(ADA);
  await read();
  let w = world();
  const ev = w.chans.get(EVENT);
  expect(ev?.kind).toBe("event");
  expect(ev?.title).toBe("开幕夜");
  expect(ev?.may).toEqual({ add: true, file: true });
  expect(w.dests.find((d) => d.id === EVENT)).toMatchObject({ kind: "event", title: "开幕夜", files: true, open: true });

  const note = await model.addItem(EVENT, { kind: "text", body: "会议笔记\n第二段" });
  const link = await model.addItem(EVENT, { kind: "link", url: "https://example.org/opening-night", tr: "开幕的回顾" });
  // An item for an event is an arc/item with its `event`, as the other apps read it; no arc/connect is needed.
  const items = device.records("arc/item").map((r) => r.body);
  expect(items).toEqual([
    { kind: "note", title: "会议笔记", text: "会议笔记\n第二段", event: `${HOST}~e1` },
    { kind: "link", title: "opening night", url: "https://example.org/opening-night", about: "开幕的回顾", event: `${HOST}~e1` },
  ]);
  expect(device.records("arc/connect")).toHaveLength(0);

  w = world();
  const chan = w.chans.get(EVENT);
  expect(chan?.list.map((x) => x.block)).toEqual(expect.arrayContaining([note, link]));
  const b = w.blocks.get(link);
  expect(b).toMatchObject({
    kind: "link",
    title: "opening night",
    body: "开幕的回顾",
    url: "https://example.org/opening-night",
    state: "open",
    inCity: true,
  });
  expect(b?.may).toEqual({ see: true, talk: true, share: true, open: true, hide: true, drop: true, mine: true });
  expect(w.blocks.get(note)).toMatchObject({ kind: "text", title: "会议笔记", body: "会议笔记\n第二段" });
  expect(b?.in.map((x) => x.chan)).toEqual([EVENT]);

  // A topic of her own, and the note placed into it too: an arc/connect.
  const topic = await model.newChannel("城史");
  await model.connect(topic, note, true);
  w = world();
  expect(w.chans.get(topic)).toMatchObject({ kind: "channel", status: "open", title: "城史", city: CITY, may: { add: true, file: true } });
  expect(
    w.blocks
      .get(note)
      ?.in.map((x) => x.chan)
      .sort(),
  ).toEqual([EVENT, topic].sort());
  // Events first, then topics.
  expect(w.dests.map((d) => [d.id, d.kind])).toEqual([
    [EVENT, "event"],
    [topic, "topic"],
  ]);
  // Renamed by its owner; another resident may not.
  await model.edit("c", topic, "title", "本城的历史");
  expect(world().chans.get(topic)?.title).toBe("本城的历史");
  device.as(BOB);
  await expect(model.edit("c", topic, "title", "我的")).rejects.toThrow("仅作者可修改");
  // A set only a coordinator makes.
  await expect(model.newChannel("精选", true)).rejects.toThrow("仅协调者可设置");
});

test("a block's event is the one its own record names; placed into another event or a topic later, it keeps it, and a block of no event has none", async () => {
  const { device, model, world, read } = open(ADA);
  device.seed(HOST, { type: "ev/event", key: "e2", to: CITY, at: now - 100_000_000, body: { ...event, title: "读书会" } });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e2`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  const E2 = idOf(`${HOST}~e2`);
  await read();
  const note = await model.addItem(EVENT, { kind: "text", body: "会议笔记" });
  expect(world().blocks.get(note)?.event).toBe(EVENT);
  // Into the second event and a topic of hers as well: arc/connect, which is no origin.
  const topic = await model.newChannel("城史");
  await model.connect(E2, note, true);
  await model.connect(topic, note, true);
  let b = world().blocks.get(note);
  expect(b?.event).toBe(EVENT);
  expect(b?.in.map((x) => x.chan).sort()).toEqual([EVENT, E2, topic].sort());

  // Added to the topic only, then placed into an event: no event it came from.
  const loose = await model.addItem(topic, { kind: "text", body: "专题里的" });
  expect(world().blocks.get(loose)?.event).toBeUndefined();
  await model.connect(EVENT, loose, true);
  b = world().blocks.get(loose);
  expect(b?.event).toBeUndefined();
  expect(b?.in.map((x) => x.chan)).toContain(EVENT);

  // A record naming an event its author may not add to places nothing there, and names no event it came from.
  device.seed("did:zu:stranger", {
    type: "arc/item",
    key: "s1",
    to: CITY,
    at: now + 1,
    body: { kind: "note", title: "外人", text: "外人", event: `${HOST}~e1` },
  });
  const stranger = (await read()).blocks.get(idOf("did:zu:stranger~s1"));
  expect(stranger?.event).toBeUndefined();
  expect(stranger?.in).toEqual([]);
});

test("taken out of the event its record names, a block came from no event; put back into it, it came from it again", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const note = await model.addItem(EVENT, { kind: "text", body: "会议笔记" });
  expect(world().blocks.get(note)?.event).toBe(EVENT);
  // The event's host takes it out (an arc/connect with off): it is in the event no more, nor said to come from it.
  device.as(HOST);
  await model.connect(EVENT, note, false);
  let b = world().blocks.get(note);
  expect(b?.in.map((x) => x.chan)).toEqual([]);
  expect(b?.event).toBeUndefined();
  expect(
    world()
      .chans.get(EVENT)
      ?.list.some((x) => x.block === note),
  ).toBe(false);
  // Its author puts it back: the event her record names is where it came from again.
  device.as(ADA);
  await model.connect(EVENT, note, true);
  b = world().blocks.get(note);
  expect(b?.event).toBe(EVENT);
  expect(b?.in.map((x) => x.chan)).toEqual([EVENT]);
});

test("a reading again reads this device only, and what did not change keeps its reference", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const id = await model.addItem(EVENT, { kind: "text", body: "笔记" });
  const before = world();
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  let changes = 0;
  model.sources.archive.subscribe(() => changes++);
  expect(await read()).toBe(before);
  expect(changes).toBe(0);
  expect(refresh).not.toHaveBeenCalled();

  // A second item: the first keeps its reference, the event's channel does not.
  await model.addItem(EVENT, { kind: "text", body: "第二条" });
  const after = world();
  expect(after).not.toBe(before);
  expect(after.blocks.get(id)).toBe(before.blocks.get(id));
  expect(after.chans.get(EVENT)).not.toBe(before.chans.get(EVENT));
  expect(refresh).not.toHaveBeenCalled();
});

test("text and links work with no way to the city: what is written waits on the device and says so", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  device.online(false);
  const id = await model.addItem(EVENT, { kind: "text", body: "断网时写的" });
  expect(device.records("arc/item")[0]?.pending).toBe(true);
  expect(world().blocks.get(id)?.pending).toBe(true);
  device.online(true);
  await device.settle();
  expect(world().blocks.get(id)?.pending).toBe(false);
});

test("several blocks go into a topic with no way to the city: each placing is written here, unsent, and sent once back online", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const a = await model.addItem(EVENT, { kind: "text", body: "第一条" });
  const b = await model.addItem(EVENT, { kind: "text", body: "第二条" });
  const c = await model.addItem(EVENT, { kind: "text", body: "第三条" });
  const topic = await model.newChannel("城史");
  device.online(false);
  // As 添加到… does for several: one placing a block, one after another.
  for (const id of [a, b, c]) await model.connect(topic, id, true);
  const placings = device.records("arc/connect");
  expect(placings).toHaveLength(3);
  expect(placings.every((r) => r.pending)).toBe(true);
  expect(
    world()
      .chans.get(topic)
      ?.list.map((x) => x.block)
      .sort(),
  ).toEqual([a, b, c].sort());
  // Taken out again offline: written here as well; the event it came from keeps it.
  await model.connect(topic, c, false);
  expect(
    world()
      .blocks.get(c)
      ?.in.map((x) => x.chan),
  ).toEqual([EVENT]);
  device.online(true);
  await device.settle();
  expect(device.records("arc/connect")).toHaveLength(3);
  expect(device.records("arc/connect").some((r) => r.pending)).toBe(false);
  expect(
    world()
      .chans.get(topic)
      ?.list.map((x) => x.block)
      .sort(),
  ).toEqual([a, b].sort());
});

test("opened with no way to the city, the archive shows what this device holds and takes what is written, marked unsent", async () => {
  const device = start(archive, { me: ADA, residents, now, offline: true });
  device.seed(BOB, { type: "arc/item", key: "n1", to: CITY, body: { kind: "note", title: "上回的笔记", text: "上回的笔记\n正文" } });
  const model = device.model<ArchiveModel>("archive");
  await device.settle();
  const w = model.sources.archive.getSnapshot();
  expect(w.read).toBe(true);
  expect(w.blocks.get(idOf(`${BOB}~n1`))).toMatchObject({ title: "上回的笔记", pending: false, may: { see: true } });
  const topic = await model.newChannel("断网时建的");
  const id = await model.addItem(topic, { kind: "text", body: "断网时写的" });
  const now_ = model.sources.archive.getSnapshot();
  expect(now_.chans.get(topic)?.pending).toBe(true);
  expect(now_.blocks.get(id)).toMatchObject({ pending: true, body: "断网时写的" });
});

test("who may hide and delete: the author, the city's coordinators, the event's host hides; others' marks do not count", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const id = await model.addItem(EVENT, { kind: "text", body: "笔记" });
  const ref = `${ADA}~${device.records("arc/item")[0]?.header.key}`;
  expect(world().blocks.get(id)?.may).toMatchObject({ hide: true, drop: true, mine: true });

  // Someone with no standing signs a hide and a delete: neither counts.
  device.seed(BOB, { type: "arc/mark", key: ref, to: CITY, at: now + 1, body: { to: "drop" } });
  device.seed(BOB, { type: "arc/hide", key: ref, to: CITY, at: now + 2, body: {} });
  let w = await read();
  expect(w.blocks.get(id)?.state).toBe("open");

  // Bob may neither hide nor delete it.
  device.as(BOB);
  w = await read();
  expect(w.blocks.get(id)?.may).toMatchObject({ see: true, hide: false, drop: false, mine: false, share: false });
  await expect(model.mark(id, "hide")).rejects.toThrow("没有权限");

  // The event's host hides it, but may not delete it; hidden, Bob no longer sees it, the host does.
  device.as(HOST);
  w = await read();
  expect(w.blocks.get(id)?.may).toMatchObject({ hide: true, drop: false });
  await model.mark(id, "hide");
  w = world();
  expect(w.blocks.get(id)).toMatchObject({ state: "hide", may: { see: true } });
  device.as(BOB);
  w = await read();
  expect(w.blocks.get(id)?.may.see).toBe(false);

  // A coordinator of the city deletes it: no one sees it.
  device.as(COORD, ["coordinator"]);
  await read();
  await model.mark(id, "drop");
  w = world();
  expect(w.blocks.get(id)).toMatchObject({ state: "drop", may: { see: false } });
});

test("an author deletes her own item: the record goes; she makes another private, seen only by her and coordinators", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const gone = await model.addItem(EVENT, { kind: "text", body: "要删的" });
  await model.mark(gone, "drop");
  expect(device.records("arc/item")).toHaveLength(0);
  expect(world().blocks.has(gone)).toBe(false);

  const mine = await model.addItem(EVENT, { kind: "link", url: "https://example.org/p" }, true);
  expect(world().blocks.get(mine)?.private).toBe(true);
  device.as(BOB);
  expect((await read()).blocks.get(mine)?.may.see).toBe(false);
  device.as(COORD, ["coordinator"]);
  expect((await read()).blocks.get(mine)?.may.see).toBe(true);
  // Opened again by its author.
  device.as(ADA);
  await read();
  await model.mark(mine, "open");
  device.as(BOB);
  expect((await read()).blocks.get(mine)?.may.see).toBe(true);
});

test("the sharer: set when adding, changed by the author or a coordinator, not by anyone else", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const id = await model.addItem(EVENT, { kind: "text", body: "讲座笔记" }, false, { who: "一位讲者", url: "https://example.org/speaker" });
  expect(world().blocks.get(id)?.sharer).toEqual({ who: "一位讲者", url: "https://example.org/speaker" });
  // Herself as the sharer is written as nothing: the adder is the sharer.
  const own = await model.addItem(EVENT, { kind: "text", body: "自己的" }, false, { by: ADA });
  expect(world().blocks.get(own)?.sharer).toEqual({ by: ADA });

  device.as(BOB);
  let w = await read();
  expect(w.blocks.get(id)?.may.share).toBe(false);
  await expect(model.edit("b", id, "sharer", { by: BOB })).rejects.toThrow("没有权限");
  // A sharer record from someone without the standing does not count.
  device.seed(BOB, { type: "arc/sharer", key: w.blocks.get(id)?.ref ?? "", to: CITY, at: now + 5, body: { sharer: { by: BOB } } });
  w = await read();
  expect(w.blocks.get(id)?.sharer).toEqual({ who: "一位讲者", url: "https://example.org/speaker" });

  device.as(COORD, ["coordinator"]);
  w = await read();
  expect(w.blocks.get(id)?.may.share).toBe(true);
  await model.edit("b", id, "sharer", { by: BOB });
  expect(world().blocks.get(id)?.sharer).toEqual({ by: BOB });
});

test("comments and edits: from those who may, and an author's own title and text", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const id = await model.addItem(EVENT, { kind: "text", body: "初稿" });
  await model.edit("b", id, "body", "定稿");
  await model.edit("b", id, "title", "会议纪要");
  expect(world().blocks.get(id)).toMatchObject({ title: "会议纪要", body: "定稿" });
  await model.comment(id, "写得清楚");
  device.seed("did:zu:stranger", {
    type: "arc/comment",
    key: "c9",
    to: CITY,
    at: now + 9,
    body: { item: `${ADA}~${device.records("arc/item")[0]?.header.key}`, text: "外人的话" },
  });
  const w = await read();
  expect(w.comments.get(id)?.map((c) => c.body.text)).toEqual(["写得清楚"]);
  device.as(BOB);
  await read();
  await expect(model.edit("b", id, "body", "改别人的")).rejects.toThrow("仅作者可修改");
});

test("a hide from someone without the standing is not honoured, and a link that is not http(s) keeps no address", async () => {
  const { device, world } = open(BOB);
  device.seed(ADA, {
    type: "arc/item",
    key: "n1",
    to: CITY,
    body: { kind: "note", title: "会议笔记", text: "第一段\n\n第二段", event: `${HOST}~e1` },
  });
  device.seed("did:zu:mallory", { type: "arc/hide", key: `${ADA}~n1`, to: CITY, body: {} });
  device.seed(ADA, { type: "arc/item", key: "l1", to: CITY, body: { kind: "link", title: "坏链接", url: "javascript:alert(1)" } });
  await device.settle();
  const w = world();
  const note = w.blocks.get(idOf(`${ADA}~n1`));
  expect(note).toMatchObject({ state: "open", may: { see: true, talk: true, hide: false, drop: false } });
  expect(w.blocks.get(idOf(`${ADA}~l1`))?.url).toBe("");
});

test("someone who is not a resident reads, but may neither add to the city's event nor comment", async () => {
  const { device, model, world } = open("did:zu:guest", [], { resident: false });
  device.seed(ADA, { type: "arc/item", key: "n1", to: CITY, body: { kind: "note", title: "会议笔记", text: "正文", event: `${HOST}~e1` } });
  await device.settle();
  const w = world();
  expect(w.blocks.get(idOf(`${ADA}~n1`))?.may).toMatchObject({ see: true, talk: false });
  expect(w.chans.get(EVENT)?.may.add).toBe(false);
  expect(w.dests).toEqual([]);
  await expect(model.addItem(EVENT, { kind: "text", body: "外人" })).rejects.toThrow("无法添加到此处");
  await expect(model.comment(idOf(`${ADA}~n1`), "外人的话")).rejects.toThrow("此处不可评论");
});

test("how the person looks is remembered on this device: the space the archive opens on, and AI 整理", async () => {
  const { device, model } = open(ADA);
  await device.settle();
  expect(model.sources.pref.getSnapshot()).toEqual({});
  await model.setPref("space", "me");
  await model.setPref("tidy", false);
  expect(model.sources.pref.getSnapshot()).toEqual({ space: "me", tidy: false });
  // Kept in the device's data, where the next opening of the app reads it.
  expect(device.kept.get(`${Prefs.type}\u0000pref`)).toEqual({ space: "me", tidy: false });
  // Back to the city's; a space that is neither is the city's, as when none was chosen.
  await model.setPref("space", "city");
  expect(model.sources.pref.getSnapshot()).toEqual({ space: "city", tidy: false });
  await model.setPref("space", "elsewhere");
  expect(model.sources.pref.getSnapshot()).toEqual({ tidy: false });
});

test("the space is remembered with the device offline: it is this device's own data, and nothing waits to be sent", async () => {
  const { device, model } = open(ADA, [], { offline: true });
  await device.settle();
  await model.setPref("space", "me");
  expect(model.sources.pref.getSnapshot()).toEqual({ space: "me" });
  expect(device.kept.get(`${Prefs.type}\u0000pref`)).toEqual({ space: "me" });
  expect(device.records().filter((r) => r.header.type.startsWith("arc/"))).toEqual([]);
});

test("an event's dates are drawn in its own zone, as 活动 draws them; in the person's when its host named none", async () => {
  const device = start(archive, { me: ADA, residents, now, zone: 8 * 60 });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "e1", to: CITY, at: now - 100_000_000, body: { ...event, tz: "Asia/Bangkok" } });
  device.seed(HOST, { type: "ev/event", key: "e2", to: CITY, at: now - 100_000_000, body: { ...event, title: "无时区" } });
  for (const key of ["e1", "e2"])
    device.seed(COORD, { type: "ev/review", key: `${HOST}~${key}`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  await device.settle();
  const w = device.model<ArchiveModel>("archive").sources.archive.getSnapshot();
  expect(w.chans.get(EVENT)?.ev?.tz).toBe("Asia/Bangkok");
  // The person's zone, eight hours ahead of UTC.
  expect(w.chans.get(idOf(`${HOST}~e2`))?.ev?.tz).toBe("Etc/GMT-8");
});

test("any resident may add to an event, offline too, though its host lives elsewhere and no one has reviewed it", async () => {
  const OUTSIDER = "did:zu:outsider";
  const { device, model, world } = open(ADA, [], { offline: true });
  device.seed(OUTSIDER, { type: "ev/event", key: "e9", to: CITY, at: now - 100_000_000, body: { ...event, title: "外城来的一场" } });
  await device.settle();
  const away = idOf(`${OUTSIDER}~e9`);
  expect(world().chans.get(away)?.ev?.review).toBe("ok");
  expect(world().chans.get(away)?.may).toEqual({ add: true, file: true });
  const id = await model.addItem(away, { kind: "text", body: "居民补的纪要" });
  expect(world().blocks.get(id)).toMatchObject({ kind: "text", pending: true });
  const held = world().chans.get(away)?.list ?? [];
  expect(held.some((x) => x.block === id)).toBe(true);
  // Someone who does not live here and was not checked in still may not.
  device.as("did:zu:guest");
  await device.settle();
  expect(world().chans.get(away)?.may.add).toBe(false);
});

test("a secondary co-host or checked-in visitor may add materials and files while offline, marked pending until synced", async () => {
  const COHOST = "did:zu:cohost";
  const VISITOR = "did:zu:visitor";
  const { device, model, world } = open(COHOST, [], { offline: true, resident: false });
  device.seed(HOST, { type: "ev/hosts", key: `${HOST}~e1`, to: CITY, at: now - 90_000_000, body: { hosts: [HOST, COHOST] } });
  await device.settle();

  expect(world().chans.get(EVENT)?.may).toEqual({ add: true, file: true });
  const noteId = await model.addItem(EVENT, { kind: "text", body: "断网时联合主办补的现场纪要" });
  expect(world().blocks.get(noteId)).toMatchObject({ kind: "text", pending: true });

  // Once a non-resident visitor is checked in by a host, they also unlock material & file upload offline.
  device.seed(COHOST, {
    type: "ev/seen",
    key: `e1~${VISITOR}`,
    to: CITY,
    at: now - 80_000_000,
    body: { event: `${HOST}~e1`, who: VISITOR, how: "scan" },
  });
  device.as(VISITOR);
  await device.settle();
  expect(world().chans.get(EVENT)?.may).toEqual({ add: true, file: true });
  const visitorLink = await model.addItem(EVENT, { kind: "link", url: "https://example.org/slides" });
  expect(world().blocks.get(visitorLink)).toMatchObject({ kind: "link", pending: true });
});

test("events carry their tags onto ArcEvent so the archive material wall can filter by event tags and dates", async () => {
  const { device, world, read } = open(ADA);
  device.seed(HOST, {
    type: "ev/event",
    key: "e-tagged",
    to: CITY,
    at: now - 50_000_000,
    body: { ...event, title: "共居治理工作坊", tags: ["共居", "治理"] },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e-tagged`, to: CITY, at: now - 49_000_000, body: { ok: true } });
  await read();
  const taggedChan = world().chans.get(idOf(`${HOST}~e-tagged`));
  expect(taggedChan?.ev?.tags).toEqual(["共居", "治理"]);
});

test("approved going visitors and self-checked-in visitors may add materials and files after an event, offline too", async () => {
  const GOING = "did:zu:going-visitor";
  const SELF = "did:zu:self-visitor";
  const PENDING = "did:zu:pending-visitor";
  const { device, model, world } = open(GOING, [], { offline: true, resident: false });
  device.seed(HOST, {
    type: "ev/event",
    key: "e-self",
    to: CITY,
    at: now - 100_000_000,
    body: { ...event, title: "自助签到场", checkin: "self", checkinCode: "venue-123" },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "e-approve",
    to: CITY,
    at: now - 100_000_000,
    body: { ...event, title: "需审批场", approve: true, approveSince: now - 99_000_000 },
  });
  device.seed(GOING, { type: "ev/join", key: `${HOST}~e1`, to: CITY, at: now - 90_000_000, body: {} });
  device.seed(SELF, { type: "ev/checkin", key: `${HOST}~e-self`, to: CITY, at: now - 85_000_000, body: { code: "venue-123" } });
  device.seed(PENDING, { type: "ev/join", key: `${HOST}~e-approve`, to: CITY, at: now - 90_000_000, body: {} });
  await device.settle();

  expect(world().chans.get(EVENT)?.may).toEqual({ add: true, file: true });
  const goingNote = await model.addItem(EVENT, { kind: "text", body: "已报名访客会后补传" });
  expect(world().blocks.get(goingNote)).toMatchObject({ kind: "text", pending: true });

  device.as(SELF);
  await device.settle();
  const selfChanId = idOf(`${HOST}~e-self`);
  expect(world().chans.get(selfChanId)?.may).toEqual({ add: true, file: true });
  const selfNote = await model.addItem(selfChanId, { kind: "text", body: "自助签到访客会后补传" });
  expect(world().blocks.get(selfNote)).toMatchObject({ kind: "text", pending: true });

  device.as(PENDING);
  await device.settle();
  expect(world().chans.get(idOf(`${HOST}~e-approve`))?.may.add).toBe(false);
});
