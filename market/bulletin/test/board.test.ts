// What 布告栏 hands to the view that came with pol (V0.2's board): read from
// the records, answered at once, and changed only by someone in office.

import { start, typesAsked } from "@pol/app-kit/testing";
import type { BulletinBoard } from "@pol/app-kit/views/bulletin";
import { expect, test } from "vitest";
import { dayOf, textOf } from "../src/board.ts";
import * as bulletin from "../src/index.ts";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const boardOn = (device: ReturnType<typeof start>): BulletinBoard => {
  const shown = device.shown();
  expect(shown?.view).toBe("bulletin");
  return shown?.api as BulletinBoard;
};

test("the board answers at once, from what it has read: the city, today, the notices of those in office", async () => {
  const now = Date.UTC(2026, 10, 18, 12, 0);
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], residents: ["did:zu:ada", "did:zu:bob"], now });
  const board = boardOn(device);
  // Before anything is read: no city, nothing to show, and no waiting.
  expect(board.city()).toBeNull();
  expect(board.notices({ id: "did:zu:city", name: "本城" })).toEqual([]);

  device.seed("did:zu:ada", {
    type: "notice/post",
    key: "a",
    to: "did:zu:city",
    at: now - 60_000,
    body: { title: "周五停水", text: "上午九点到十二点。" },
  });
  device.seed("did:zu:mallory", { type: "notice/post", key: "x", to: "did:zu:city", at: now - 30_000, body: { text: "假告示" } });
  device.seed("did:zu:ada", {
    type: "city/role",
    key: "r1",
    to: "did:zu:city",
    at: now - 10_000,
    body: { who: "did:zu:bob", kind: "resident", ok: true },
  });
  let changes = 0;
  board.watch(() => changes++);
  board.load();
  await settle();

  const city = board.city();
  expect(city).toEqual({ id: "did:zu:city", name: "本城" });
  if (!city) return;
  expect(changes).toBeGreaterThan(0);
  expect(board.can(city)).toBe(true);
  expect(board.count(city)).toBe(2);
  // A notice with a title reads as V0.2's board shows it: the title on a line above the text. The one signed by no one in office is not there.
  expect(board.notices(city).map((n) => n.body.text)).toEqual(["周五停水\n上午九点到十二点。"]);
  expect(board.today(city)).toMatchObject({ joined: 1, posted: 1, events: [] });
  // Of what the city keeps from V0.2, the board asks for the notices and today's events: no recording, no item, no card.
  expect(typesAsked(device, "v02-")).toEqual(["v02-ev/*", "v02-notice/post"]);
});

test("a coordinator posts the text alone and takes it down; a resident does neither", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"] });
  const board = boardOn(device);
  board.load();
  await settle();
  const city = board.city();
  if (!city) throw new Error("the city was not read");

  expect(await board.post("  明天集市照常  ")).toBe(true);
  expect(device.records("notice/post").map((r) => r.body)).toEqual([{ text: "明天集市照常" }]);
  expect(await board.post("   ")).toBe(false);
  const [notice] = board.notices(city);
  if (!notice) throw new Error("the notice is not on the board");
  expect(await board.takeDown(notice)).toBe(true);
  expect(device.records("notice/post")).toHaveLength(0);

  device.as("did:zu:bob");
  board.load();
  await settle();
  expect(board.can(city)).toBe(false);
  await expect(board.post("我也想贴")).rejects.toThrow("仅协调者可张贴告示");
});

test("today's events come with their own zone, for the view to write their times in", async () => {
  const now = Date.UTC(2026, 10, 18, 2, 0);
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], now });
  const start1 = Date.UTC(2026, 10, 18, 7, 0);
  const body = { title: "夜谈", start: start1, end: start1 + 3_600_000, place: "", about: "" };
  device.seed("did:zu:ada", { type: "ev/event", key: "talk", to: "did:zu:city", body: { ...body, tz: "Asia/Bangkok" } });
  device.seed("did:zu:ada", { type: "ev/event", key: "walk", to: "did:zu:city", body: { ...body, title: "散步" } });
  const board = boardOn(device);
  board.load();
  await settle();
  const city = board.city();
  if (!city) throw new Error("the city was not read");
  const events = [...board.today(city).events].sort((a, b) => (a.id < b.id ? -1 : 1));
  // An event written with no zone hands an empty one: the view draws it in the viewer's.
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
