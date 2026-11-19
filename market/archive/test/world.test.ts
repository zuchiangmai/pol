// What 档案馆 hands to the view that came with pol (V0.2's archive): the world
// folded from the city's records, answered at once, and actions that decide
// in themselves who may do them.

import { start } from "@pol/app-kit/testing";
import type { ArchiveApi, ArcWorld } from "@pol/app-kit/views/archive";
import { expect, test } from "vitest";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import { sha256 } from "../src/sha.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const COORD = "did:zu:coord";
const residents = [HOST, ADA, BOB, COORD];
const now = Date.UTC(2026, 10, 18, 12, 0);
const event = { title: "开幕夜", start: now - 86_400_000, end: now - 80_000_000, place: "广场", about: "" };

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function open(me: string, roles: ("coordinator" | "curator")[] = [], options: { offline?: boolean } = {}) {
  const device = start(archive, { me, roles, residents, now, ...options });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "e1", to: CITY, at: now - 100_000_000, body: event });
  // A coordinator put it on the calendar.
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  const api = device.shown()?.api as ArchiveApi;
  expect(device.shown()?.view).toBe("archive");
  return { device, api };
}
const read = async (api: ArchiveApi): Promise<ArcWorld> => {
  api.load();
  await settle();
  return api.world();
};
const EVENT = idOf(`${HOST}~e1`);

test("the same api draws the archive's page and its block on an event's page", () => {
  const { device, api } = open(ADA);
  expect(device.allShown().map((s) => s.view)).toEqual(["archive.materials", "archive"]);
  expect(device.allShown()[0]?.api).toBe(api);
});

test("ids are the SHA-256 of a record's ref", () => {
  expect(sha256("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  expect(sha256("档案馆")).toBe("b5b2e23bb1c4648c6dc968761109e58ec2c1e6ef82484f2b147dd8678f1407a3");
});

test("a resident adds a text and a link to the city's event; the event's channel holds them, the shelf and sections read them", async () => {
  const { device, api } = open(ADA);
  let w = await read(api);
  const ev = w.chans.get(EVENT);
  expect(ev?.kind).toBe("event");
  expect(ev?.title).toBe("开幕夜");
  if (!ev) return;
  expect(api.canAdd(ev, w)).toBe(true);
  expect(api.dests(w).map((d) => d.id)).toContain(EVENT);

  const note = await api.addItem(EVENT, { kind: "text", body: "会议笔记\n第二段" });
  const link = await api.addItem(EVENT, { kind: "link", url: "https://example.org/opening-night", tr: "开幕的回顾" });
  // An item for an event is an arc/item with its `event`, as the other apps read it; no arc/connect is needed.
  const items = device.records("arc/item").map((r) => r.body);
  expect(items).toEqual([
    { kind: "note", title: "会议笔记", text: "会议笔记\n第二段", event: `${HOST}~e1` },
    { kind: "link", title: "opening night", url: "https://example.org/opening-night", about: "开幕的回顾", event: `${HOST}~e1` },
  ]);
  expect(device.records("arc/connect")).toHaveLength(0);

  w = api.world();
  const chan = w.chans.get(EVENT);
  expect(chan?.list.map((x) => x.block)).toEqual(expect.arrayContaining([note, link]));
  const b = w.blocks.get(link);
  expect(b).toMatchObject({
    kind: "link",
    title: "opening night",
    body: "开幕的回顾",
    url: "https://example.org/opening-night",
    state: "open",
  });
  expect(w.blocks.get(note)).toMatchObject({ kind: "text", title: "会议笔记", body: "会议笔记\n第二段" });
  expect(b?.in.map((x) => x.chan)).toEqual([EVENT]);
  expect(api.have(EVENT, w)).toEqual(["https://example.org/opening-night"]);

  // A topic of her own, and the note placed into it too: an arc/connect.
  const topic = await api.newChannel("城史");
  await api.connect(topic, note, true);
  w = api.world();
  expect(w.chans.get(topic)).toMatchObject({ kind: "channel", status: "open", title: "城史", city: CITY });
  expect(
    w.blocks
      .get(note)
      ?.in.map((x) => x.chan)
      .sort(),
  ).toEqual([EVENT, topic].sort());
  // Renamed by its owner; another resident may not.
  await api.edit("c", topic, "title", "本城的历史");
  expect(api.world().chans.get(topic)?.title).toBe("本城的历史");
  device.as(BOB);
  await expect(api.edit("c", topic, "title", "我的")).rejects.toThrow("仅作者可修改");
  // A set only a coordinator makes.
  await expect(api.newChannel("精选", true)).rejects.toThrow("仅协调者可设置");
});

test("text and links work with no way to the city: what is written waits on the device and says so", async () => {
  const { device, api } = open(ADA, [], { offline: true });
  await read(api);
  const id = await api.addItem(EVENT, { kind: "text", body: "断网时写的" });
  expect(device.records("arc/item")[0]?.pending).toBe(true);
  expect(api.world().blocks.get(id)?.pending).toBe(true);
  device.online(true);
  await settle();
  expect(api.world().blocks.get(id)?.pending).toBe(false);
});

test("who may hide and delete: the author, the city's coordinators, the event's host hides; others' marks do not count", async () => {
  const { device, api } = open(ADA);
  await read(api);
  const id = await api.addItem(EVENT, { kind: "text", body: "笔记" });
  const ref = `${ADA}~${device.records("arc/item")[0]?.header.key}`;
  let w = api.world();
  const b = w.blocks.get(id);
  if (!b) throw new Error("no block");
  expect(api.canMark(w, b, "hide")).toBe(true);
  expect(api.canMark(w, b, "drop")).toBe(true);
  expect(api.canMark(w, b, "mine")).toBe(true);

  // Someone with no standing signs a hide and a delete: neither counts.
  device.seed(BOB, { type: "arc/mark", key: ref, to: CITY, at: now + 1, body: { to: "drop" } });
  device.seed(BOB, { type: "arc/hide", key: ref, to: CITY, at: now + 2, body: {} });
  w = await read(api);
  expect(w.blocks.get(id)?.state).toBe("open");

  // Bob may neither hide nor delete it through the api.
  device.as(BOB);
  w = await read(api);
  const seen = w.blocks.get(id);
  if (!seen) throw new Error("no block");
  expect(api.canMark(w, seen, "hide")).toBe(false);
  await expect(api.mark(id, "hide")).rejects.toThrow("没有权限");

  // The event's host hides it, but may not delete it; hidden, Bob no longer sees it, the host does.
  device.as(HOST);
  w = await read(api);
  const forHost = w.blocks.get(id);
  if (!forHost) throw new Error("no block");
  expect(api.canMark(w, forHost, "drop")).toBe(false);
  await api.mark(id, "hide");
  w = api.world();
  expect(w.blocks.get(id)?.state).toBe("hide");
  expect(api.seen(w, w.blocks.get(id) as never)).toBe(true);
  device.as(BOB);
  w = await read(api);
  expect(api.seen(w, w.blocks.get(id) as never)).toBe(false);

  // A coordinator of the city deletes it: no one sees it.
  device.as(COORD, ["coordinator"]);
  w = await read(api);
  await api.mark(id, "drop");
  w = api.world();
  expect(w.blocks.get(id)?.state).toBe("drop");
  expect(api.seen(w, w.blocks.get(id) as never)).toBe(false);
});

test("an author deletes her own item: the record goes; she makes another private, seen only by her and coordinators", async () => {
  const { device, api } = open(ADA);
  await read(api);
  const gone = await api.addItem(EVENT, { kind: "text", body: "要删的" });
  await api.mark(gone, "drop");
  expect(device.records("arc/item")).toHaveLength(0);
  expect(api.world().blocks.has(gone)).toBe(false);

  const mine = await api.addItem(EVENT, { kind: "link", url: "https://example.org/p" }, true);
  let w = api.world();
  expect(w.blocks.get(mine)?.private).toBe(true);
  device.as(BOB);
  w = await read(api);
  expect(api.seen(w, w.blocks.get(mine) as never)).toBe(false);
  device.as(COORD, ["coordinator"]);
  w = await read(api);
  expect(api.seen(w, w.blocks.get(mine) as never)).toBe(true);
  // Opened again by its author.
  device.as(ADA);
  await read(api);
  await api.mark(mine, "open");
  device.as(BOB);
  w = await read(api);
  expect(api.seen(w, w.blocks.get(mine) as never)).toBe(true);
});

test("the sharer: set when adding, changed by the author or a coordinator, not by anyone else", async () => {
  const { device, api } = open(ADA);
  await read(api);
  const id = await api.addItem(EVENT, { kind: "text", body: "讲座笔记" }, false, { who: "一位讲者", url: "https://example.org/speaker" });
  let w = api.world();
  expect(w.blocks.get(id)?.sharer).toEqual({ who: "一位讲者", url: "https://example.org/speaker" });
  // Herself as the sharer is written as nothing: the adder is the sharer.
  const own = await api.addItem(EVENT, { kind: "text", body: "自己的" }, false, { by: ADA });
  expect(api.world().blocks.get(own)?.sharer).toEqual({ by: ADA });

  device.as(BOB);
  w = await read(api);
  expect(api.canShare(w, w.blocks.get(id) as never)).toBe(false);
  await expect(api.edit("b", id, "sharer", { by: BOB })).rejects.toThrow("没有权限");
  // A sharer record from someone without the standing does not count.
  device.seed(BOB, { type: "arc/sharer", key: w.blocks.get(id)?.ref ?? "", to: CITY, at: now + 5, body: { sharer: { by: BOB } } });
  w = await read(api);
  expect(w.blocks.get(id)?.sharer).toEqual({ who: "一位讲者", url: "https://example.org/speaker" });

  device.as(COORD, ["coordinator"]);
  w = await read(api);
  expect(api.canShare(w, w.blocks.get(id) as never)).toBe(true);
  await api.edit("b", id, "sharer", { by: BOB });
  expect(api.world().blocks.get(id)?.sharer).toEqual({ by: BOB });
});

test("comments and edits: from those who may, and an author's own title and text", async () => {
  const { device, api } = open(ADA);
  await read(api);
  const id = await api.addItem(EVENT, { kind: "text", body: "初稿" });
  await api.edit("b", id, "body", "定稿");
  await api.edit("b", id, "title", "会议纪要");
  expect(api.world().blocks.get(id)).toMatchObject({ title: "会议纪要", body: "定稿" });
  await api.comment(id, "写得清楚");
  device.seed("did:zu:stranger", {
    type: "arc/comment",
    key: "c9",
    to: CITY,
    at: now + 9,
    body: { item: `${ADA}~${device.records("arc/item")[0]?.header.key}`, text: "外人的话" },
  });
  const w = await read(api);
  expect(w.comments.get(id)?.map((c) => c.body.text)).toEqual(["写得清楚"]);
  device.as(BOB);
  await read(api);
  await expect(api.edit("b", id, "body", "改别人的")).rejects.toThrow("仅作者可修改");
});

test("an event's dates are drawn in its own zone, as 活动 draws them; in the person's when its host named none", async () => {
  const device = start(archive, { me: ADA, residents, now, zone: 8 * 60 });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "e1", to: CITY, at: now - 100_000_000, body: { ...event, tz: "Asia/Bangkok" } });
  device.seed(HOST, { type: "ev/event", key: "e2", to: CITY, at: now - 100_000_000, body: { ...event, title: "无时区" } });
  for (const key of ["e1", "e2"])
    device.seed(COORD, { type: "ev/review", key: `${HOST}~${key}`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  const w = await read(device.shown()?.api as ArchiveApi);
  expect(w.chans.get(EVENT)?.ev?.tz).toBe("Asia/Bangkok");
  // The person's zone, eight hours ahead of UTC.
  expect(w.chans.get(idOf(`${HOST}~e2`))?.ev?.tz).toBe("Etc/GMT-8");
});
