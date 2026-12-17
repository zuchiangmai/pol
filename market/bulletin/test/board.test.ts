import { checkUnit } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, readingsAsked, start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { dayOf, textOf } from "../src/board.ts";
import * as bulletin from "../src/index.ts";
import type { BulletinModel } from "../src/model.ts";
import { Notices } from "../src/records.ts";
import { bulletinUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);

test("the board is read from the records here: the city, today, the notices of those in office", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], residents: ["did:zu:ada", "did:zu:bob"], now: NOW });
  const model = device.model<BulletinModel>("bulletin");
  expect(model.sources.board.getSnapshot()).toMatchObject({ city: null, notices: [], can: false });

  device.seed("did:zu:ada", {
    type: "notice/post",
    key: "a",
    to: "did:zu:city",
    at: NOW - 60_000,
    body: { title: "周五停水", text: "上午九点到十二点。" },
  });
  device.seed("did:zu:mallory", { type: "notice/post", key: "x", to: "did:zu:city", at: NOW - 30_000, body: { text: "假告示" } });
  device.seed("did:zu:ada", {
    type: "city/role",
    key: "r1",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: { who: "did:zu:bob", kind: "resident", ok: true },
  });
  let changes = 0;
  model.sources.board.subscribe(() => changes++);
  await device.settle();

  const board = model.sources.board.getSnapshot();
  expect(changes).toBe(1);
  expect(board.city).toEqual({ id: "did:zu:city", name: "本城" });
  expect(board.can).toBe(true);
  expect(board.residents).toBe(2);
  expect(board.notices.map((n) => n.body.text)).toEqual(["周五停水\n上午九点到十二点。"]);
  expect(board.today).toMatchObject({ joined: 1, posted: 1, events: [] });
  expect(readingsAsked(device, "did:zu:city")).toEqual(["ev/*", "notice/post"]);
});

test("reading again reads this device alone, and a board that did not change is the same board; a part that did not change is the same part", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const model = device.model<BulletinModel>("bulletin");
  await device.settle();
  const first = model.sources.board.getSnapshot();

  device.online(true);
  await device.settle();
  expect(model.sources.board.getSnapshot()).toBe(first);
  expect(refresh).not.toHaveBeenCalled();

  const posted = await model.commands.post.run({ text: "明天集市照常" });
  expect(posted.ok).toBe(true);
  const next = model.sources.board.getSnapshot();
  expect(next).not.toBe(first);
  expect(next.notices).not.toBe(first.notices);
  expect(next.programs).toBe(first.programs);
  expect(next.city).toBe(first.city);
  expect(refresh).not.toHaveBeenCalled();
});

test("city publications and other coordinators’ notices are readable but never withdrawable as my own", async () => {
  const city = "did:zu:city";
  const me = "did:zu:ada";
  const other = "did:zu:sam";
  const device = start(bulletin, { city, me, roles: ["coordinator"], now: NOW });
  device.office("coordinator", [other]);
  const model = device.model<BulletinModel>("bulletin");
  const record = { type: "notice/post", key: "workshop", to: city };
  const via = { agent: "did:key:assistant", job: "publish" };
  device.seed(city, { ...record, at: NOW - 5, body: { text: "City publication", via } });
  device.seed("did:zu:visitor", { ...record, at: NOW - 4, body: { text: "Imitation", via } });
  device.seed(other, { ...record, at: NOW - 3, body: { text: "Other notice" } });
  device.seed(me, { ...record, at: NOW - 2, body: { text: "My notice" } });
  device.seed(city, { ...record, key: "reading", at: NOW - 1, body: { text: "Unlinked reading", v02: { by: "old" } } });
  await device.settle();

  const listed = await model.commands.list.run({});
  if (!listed.ok) throw new Error("Missing board");
  expect(listed.data.notices.map((notice) => notice.text)).toEqual(["My notice", "Other notice", "City publication"]);
  for (const item of listed.data.notices.filter((notice) => notice.by !== me)) {
    for (const id of [item.id, item.code]) {
      expect(await model.commands.takeDown.run({ id })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
  }
  expect((await model.commands.takeDown.run({ id: record.key })).ok).toBe(false);
  expect(device.records("notice/post")).toHaveLength(5);
  expect((await model.commands.takeDown.run({ id: `${me}~workshop` })).ok).toBe(true);
  expect(model.sources.board.getSnapshot().notices.map((n) => n.body.text)).toEqual(["Other notice", "City publication"]);
  device.dispose();
});

test("a coordinator posts the text alone and takes it down by short code or id; a resident gets forbidden", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  const model = device.model<BulletinModel>("bulletin");
  await device.settle();

  const posted = await model.commands.post.run({ text: "  明天集市照常  " });
  expect(posted.ok).toBe(true);
  if (!posted.ok) throw new Error("expected post to succeed");
  expect(posted.data.code).toBeTruthy();
  expect(device.records("notice/post").map((r) => r.body)).toEqual([{ text: "明天集市照常" }]);

  const empty = await model.commands.post.run({ text: "   " });
  expect(empty.ok).toBe(false);
  if (!empty.ok) expect(empty.error.code).toBe("invalid");

  const tooLong = await model.commands.post.run({ text: "长".repeat(1001) });
  expect(tooLong.ok).toBe(false);
  if (!tooLong.ok) expect(tooLong.error.code).toBe("invalid");

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.notices).toHaveLength(1);
    expect(listed.data.notices[0]?.code).toBe(posted.data.code);
  }

  const missing = await model.commands.takeDown.run({ id: "nobody~nothing" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) expect(missing.error.code).toBe("not_found");

  const removed = await model.commands.takeDown.run({ id: posted.data.code });
  expect(removed.ok).toBe(true);
  expect(device.records("notice/post")).toHaveLength(0);
  expect(model.sources.board.getSnapshot().notices).toEqual([]);

  const posted2 = await model.commands.post.run({ text: "第二条", title: "标题", pinned: true });
  expect(posted2.ok).toBe(true);
  if (!posted2.ok) throw new Error("expected second post to succeed");
  const removedById = await model.commands.takeDown.run({ id: posted2.data.id });
  expect(removedById.ok).toBe(true);
  expect(device.records("notice/post")).toHaveLength(0);

  const resident = start(bulletin, { me: "did:zu:bob", now: NOW });
  const theirs = resident.model<BulletinModel>("bulletin");
  await resident.settle();
  expect(theirs.sources.board.getSnapshot().can).toBe(false);
  const denied = await theirs.commands.post.run({ text: "我也想贴" });
  expect(denied.ok).toBe(false);
  if (!denied.ok) {
    expect(denied.error.code).toBe("forbidden");
    expect(denied.error.messageKey).toBe("Only coordinators can post notices.");
  }
});

test("with no way to the city a notice is on the board at once and waits; once the city has it, it waits no more", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now: NOW, offline: true });
  const model = device.model<BulletinModel>("bulletin");
  await device.settle();
  const posted = await model.commands.post.run({ text: "周五停水" });
  expect(posted.ok).toBe(true);
  expect(model.sources.board.getSnapshot().notices.map((n) => [n.body.text, n.pending])).toEqual([["周五停水", true]]);

  device.online(true);
  await device.settle();
  expect(model.sources.board.getSnapshot().notices.map((n) => [n.body.text, n.pending])).toEqual([["周五停水", false]]);
});

test("bulletin commands satisfy schema and offline dead-host contracts and support today/list filters", async () => {
  const device = start(bulletin, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  device.seed("did:zu:ada", {
    type: "notice/post",
    key: "today1",
    to: "did:zu:city",
    at: NOW - 1_000,
    body: { text: "Water maintenance today" },
  });
  device.seed("did:zu:ada", {
    type: "notice/post",
    key: "old1",
    to: "did:zu:city",
    at: NOW - 86_400_000 * 3,
    body: { text: "Old notice" },
  });
  const model = device.model<BulletinModel>("bulletin");
  expect(checkCommandSchemas("bulletin", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("bulletin", model.commands)).toEqual([]);

  const today = await model.commands.today.run({});
  expect(today.ok).toBe(true);
  if (today.ok) {
    expect(today.data.posted).toBe(1);
    expect(today.data.notices.map((n) => n.text)).toEqual(["Water maintenance today"]);
  }

  const searched = await model.commands.list.run({ search: "maintenance", limit: 1 });
  expect(searched.ok).toBe(true);
  if (searched.ok) {
    expect(searched.data.notices.map((n) => n.text)).toEqual(["Water maintenance today"]);
  }
});

test("today's events come with their own zone, for the page to write their times in", async () => {
  const now = Date.UTC(2026, 10, 18, 2, 0);
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now });
  const start1 = Date.UTC(2026, 10, 18, 7, 0);
  const body = { title: "夜谈", start: start1, end: start1 + 3_600_000, place: "", about: "" };
  device.seed("did:zu:ada", { type: "ev/event", key: "talk", to: "did:zu:city", body: { ...body, tz: "Asia/Bangkok" } });
  device.seed("did:zu:ada", { type: "ev/event", key: "walk", to: "did:zu:city", body: { ...body, title: "散步" } });
  const model = device.model<BulletinModel>("bulletin");
  await device.settle();
  const events = [...model.sources.board.getSnapshot().today.events].sort((a, b) => (a.id < b.id ? -1 : 1));
  expect(events).toEqual([
    { id: "did:zu:ada~talk", start: start1, title: "夜谈", tz: "Asia/Bangkok" },
    { id: "did:zu:ada~walk", start: start1, title: "散步", tz: "" },
  ]);
});

test("the viewer's day follows their zone, and a notice's text is what V0.2's board shows", () => {
  const noonUtc = Date.UTC(2026, 10, 18, 12, 0);
  expect(dayOf(noonUtc, 0)).toEqual([Date.UTC(2026, 10, 18), Date.UTC(2026, 10, 19)]);
  expect(dayOf(noonUtc, 480)).toEqual([Date.UTC(2026, 10, 17, 16), Date.UTC(2026, 10, 18, 16)]);
  expect(dayOf(Date.UTC(2026, 10, 18, 18), 480)[0]).toBe(Date.UTC(2026, 10, 18, 16));
  expect(textOf({ text: "只有正文" })).toBe("只有正文");
  expect(textOf({ title: "标题", text: "" })).toBe("标题");
});

test("bulletinUnit is order-invariant and ignores unrelated records without reallocating", () => {
  const city = "did:zu:city";
  const mk = (by: string, type: string, key: string, at: number, body?: ValueMap) => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      to: city,
      type,
      key,
      at,
      prev: [],
      body: body === undefined ? null : bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body };
  };
  const unit = bulletinUnit(city, Notices);
  const view = checkUnit(
    unit,
    [
      mk("did:zu:ada", "notice/post", "a", NOW - 20_000, { text: "旧版本" }),
      mk("did:zu:ada", "notice/post", "a", NOW - 10_000, { text: "新版本" }),
      mk("did:zu:ada", "notice/post", "b", NOW - 15_000, { text: "将撤下" }),
      mk("did:zu:ada", "notice/post", "b", NOW - 5_000, undefined),
      mk("did:zu:ada", "city/role", "r1", NOW - 1_000, { who: "did:zu:bob", kind: "resident", ok: true }),
    ],
    [mk("did:zu:ada", "other/kind", "x", NOW, { text: "ignored" })],
  );
  expect(view.notices.map((n) => n.body.text)).toEqual(["新版本"]);
  expect(view.admittedAt.get("did:zu:bob")).toBe(NOW - 1_000);
});

test("bulletin.list and bulletin.today paginate deterministically with limit and cursor", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now: NOW, offline: true, hangHost: true });
  device.seed("did:zu:ada", { type: "notice/post", key: "n1", to: "did:zu:city", at: NOW - 3_000, body: { text: "Notice 1" } });
  device.seed("did:zu:ada", { type: "notice/post", key: "n2", to: "did:zu:city", at: NOW - 2_000, body: { text: "Notice 2" } });
  device.seed("did:zu:ada", { type: "notice/post", key: "n3", to: "did:zu:city", at: NOW - 1_000, body: { text: "Notice 3" } });
  const model = device.model<BulletinModel>("bulletin");

  for (const spec of Object.values(model.commands)) {
    expect(spec.ret).toBeDefined();
  }

  const p1 = await model.commands.list.run({ limit: 2 });
  expect(p1.ok).toBe(true);
  if (!p1.ok) return;
  expect(p1.data.notices).toHaveLength(2);
  expect(p1.data.nextCursor).toBeTruthy();

  const p2 = await model.commands.list.run({ limit: 2, cursor: p1.data.nextCursor ?? "" });
  expect(p2.ok).toBe(true);
  if (!p2.ok) return;
  expect(p2.data.notices).toHaveLength(1);
  expect(p2.data.nextCursor).toBeUndefined();
  expect([...p1.data.notices, ...p2.data.notices].map((n) => n.text)).toEqual(["Notice 3", "Notice 2", "Notice 1"]);

  const t1 = await model.commands.today.run({ limit: 2 });
  expect(t1.ok).toBe(true);
  if (!t1.ok) return;
  expect(t1.data.notices).toHaveLength(2);
  expect(t1.data.nextCursor).toBe("2");

  const t2 = await model.commands.today.run({ limit: 2, cursor: t1.data.nextCursor ?? "" });
  expect(t2.ok).toBe(true);
  if (!t2.ok) return;
  expect(t2.data.notices).toHaveLength(1);
  expect(t2.data.nextCursor).toBeUndefined();

  device.dispose();
});
