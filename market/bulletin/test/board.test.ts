// 布告栏's model, driven as its interface plugin drives it: its board source
// read from the records on this device, the same reference while nothing
// changed, and changed only by someone in office. Records are seeded right
// after the app starts: its first reading waits for the city first, so they
// are there when it reads them.

import { checkUnit } from "@pol/app-kit";
import { readingsAsked, start } from "@pol/app-kit/testing";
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
  // Before anything is read: no city, nothing to show, and no waiting.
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
  // A notice with a title reads as V0.2's board shows it: the title on a line above the text. The one signed by no one in office is not there.
  expect(board.notices.map((n) => n.body.text)).toEqual(["周五停水\n上午九点到十二点。"]);
  expect(board.today).toMatchObject({ joined: 1, posted: 1, events: [] });
  // Of what the city keeps from V0.2, the board asks for the notices and today's events: no recording, no item, no card.
  expect(readingsAsked(device, "did:zu:city")).toEqual(["ev/*", "notice/post"]);
});

test("reading again reads this device alone, and a board that did not change is the same board; a part that did not change is the same part", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  // The first open asked the host for the city's chain once; from here on updates flow through ctx.projections and ctx.city.source.
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const model = device.model<BulletinModel>("bulletin");
  await device.settle();
  const first = model.sources.board.getSnapshot();

  // The records changed (what waited was delivered): folded again, and nothing on the board changed.
  device.online(true);
  await device.settle();
  expect(model.sources.board.getSnapshot()).toBe(first);
  expect(refresh).not.toHaveBeenCalled();

  await model.post("明天集市照常");
  const next = model.sources.board.getSnapshot();
  expect(next).not.toBe(first);
  expect(next.notices).not.toBe(first.notices);
  expect(next.programs).toBe(first.programs);
  expect(next.city).toBe(first.city);
  expect(refresh).not.toHaveBeenCalled();
});

test("a coordinator posts the text alone and takes it down; a resident does neither, told in source words", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  const model = device.model<BulletinModel>("bulletin");
  await device.settle();

  expect(await model.post("  明天集市照常  ")).toBe(true);
  expect(device.records("notice/post").map((r) => r.body)).toEqual([{ text: "明天集市照常" }]);
  expect(await model.post("   ")).toBe(false);
  expect(await model.post("长".repeat(1001))).toBe(false);
  const [notice] = model.sources.board.getSnapshot().notices;
  if (!notice) throw new Error("the notice is not on the board");
  expect(await model.takeDown("nobody~nothing")).toBe(false);
  expect(await model.takeDown(notice.id)).toBe(true);
  expect(device.records("notice/post")).toHaveLength(0);
  expect(model.sources.board.getSnapshot().notices).toEqual([]);

  const resident = start(bulletin, { me: "did:zu:bob", now: NOW });
  const theirs = resident.model<BulletinModel>("bulletin");
  await resident.settle();
  expect(theirs.sources.board.getSnapshot().can).toBe(false);
  await expect(theirs.post("我也想贴")).rejects.toThrow("仅协调者可张贴告示");
});

test("with no way to the city a notice is on the board at once and waits; once the city has it, it waits no more", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now: NOW, offline: true });
  const model = device.model<BulletinModel>("bulletin");
  await device.settle();
  expect(await model.post("周五停水")).toBe(true);
  expect(model.sources.board.getSnapshot().notices.map((n) => [n.body.text, n.pending])).toEqual([["周五停水", true]]);

  device.online(true);
  await device.settle();
  expect(model.sources.board.getSnapshot().notices.map((n) => [n.body.text, n.pending])).toEqual([["周五停水", false]]);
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
  // An event written with no zone hands an empty one: the page draws it in the viewer's.
  expect(events).toEqual([
    { id: "did:zu:ada~talk", start: start1, title: "夜谈", tz: "Asia/Bangkok" },
    { id: "did:zu:ada~walk", start: start1, title: "散步", tz: "" },
  ]);
});

test("the viewer's day follows their zone, and a notice's text is what V0.2's board shows", () => {
  const noonUtc = Date.UTC(2026, 10, 18, 12, 0);
  expect(dayOf(noonUtc, 0)).toEqual([Date.UTC(2026, 10, 18), Date.UTC(2026, 10, 19)]);
  // 20:00 in a zone eight hours ahead is still the 18th there; 02:00 the next day is the 19th.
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
