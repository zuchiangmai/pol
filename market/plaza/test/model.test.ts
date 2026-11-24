// 广场's model tests: automatic showcase updates from local & synced records
// (including Social Layer `sola/auto` intake, `coverFile`, and `arc/file`),
// canonical `ZuChiangMai` naming, reference stability, office checks, resident
// scholar cards, and offline local-first curation.

import { readingsAsked, start } from "@pol/app-kit/testing";
import { Cid } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { conciseRole, displayCityName } from "../src/feed.ts";
import * as plaza from "../src/index.ts";
import type { PlazaModel } from "../src/model.ts";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "../src/units.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const event = (title: string, start: number, more: Record<string, unknown> = {}) => ({
  type: "ev/event",
  key: title,
  to: CITY,
  body: { title, start, end: start + 2 * HOUR, place: "4Seas 大厅", about: "", ...more },
});

const item = (key: string, at: number, body: Record<string, string>) => ({ type: "arc/item", key, to: CITY, at, body });

const photo = (key: string, evRef: string, cid: string, at = NOW - HOUR, more: Record<string, unknown> = {}) => ({
  type: "arc/file",
  key,
  to: CITY,
  at,
  body: {
    kind: "image",
    title: key,
    event: evRef,
    file: { cid, type: "image/webp", size: 1024 },
    w: 1200,
    h: 800,
    ...more,
  },
});

function seeded(me = "did:zu:host", roles: readonly ("curator" | "coordinator")[] = ["curator"], offline = false) {
  const device = start(plaza, { me, roles, residents: ["did:zu:host", "did:zu:res"], now: NOW, offline });
  if (me !== "did:zu:host") device.office("curator", ["did:zu:host"]);
  device.seed(CITY, { type: CITY_CARD_TYPE, key: CITY_CARD_KEY, to: CITY, body: { name: "Zuzalu ChiangMai" } });
  device.seed("did:zu:host", event("读书会", NOW - 3 * DAY));
  device.seed("did:zu:host", event("开幕论坛", NOW - DAY, { state: "ended" }));
  device.seed("did:zu:host", event("正在开", NOW - HOUR, { tz: "Asia/Bangkok" }));
  device.seed("did:zu:host", event("下周的", NOW + 7 * DAY));
  device.seed("did:zu:res", photo("p1", "did:zu:host~开幕论坛", "bafkreiopen1"));
  device.seed(
    "did:zu:res",
    item("n1", NOW - 2 * DAY, { kind: "note", title: "读书笔记", text: "第三章讲公地。", event: "did:zu:host~读书会" }),
  );
  device.seed("did:zu:res", {
    type: "site/card",
    key: "card",
    to: CITY,
    at: NOW - HOUR,
    body: { name: "Andy", bio: "复旦大学历史地理学博士。以地理读历史。", links: [] },
  });
  device.seed("did:zu:res", { type: "garden/name", key: "andy", to: CITY, at: NOW - HOUR, body: {} });
  return device;
}

test("showcase folds city metrics, normalizes ZuChiangMai, extracts clean photos, and lists resident creators automatically", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  expect(model.sources.plaza.getSnapshot()).toEqual({ city: null, coming: [], events: [], residents: [], mine: false });

  await device.settle();
  expect(readingsAsked(device, CITY)).toEqual(["arc/item", "ev/*", "garden/name", "pol/city", "site/card"]);

  const p = model.sources.plaza.getSnapshot();
  expect(p.city).toEqual({
    id: CITY,
    name: "ZuChiangMai",
    count: 2,
    eventsTotal: 4,
    worksTotal: 3,
  });
  expect(p.mine).toBe(true);
  expect(p.coming.map((e) => [e.title, e.tz])).toEqual([
    ["正在开", "Asia/Bangkok"],
    ["下周的", ""],
  ]);
  // Visual events lead before text-only events, both automatically shown (`shown: true`).
  expect(p.events.map((e) => [e.title, e.photos.length, e.count, e.shown, e.pinned])).toEqual([
    ["开幕论坛", 1, 1, true, false],
    ["读书会", 0, 1, true, false],
  ]);
  expect(p.residents).toEqual([
    {
      did: "did:zu:res",
      name: "Andy",
      role: "复旦大学历史地理学博士",
      href: "/@andy",
      at: NOW - HOUR,
    },
  ]);
});

test("automatic updates: Social Layer intake events and events with coverFile appear automatically without manual curation", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();

  // Reviewer enables automatic Social Layer intake (`sola/auto`) for group "4seas", and city host syncs an event with external `image`.
  device.seed("did:zu:host", { type: "sola/auto", key: "4seas", to: CITY, body: { on: true, key: CITY } });
  device.seed(CITY, {
    type: "ev/event",
    key: "sola-market",
    to: CITY,
    body: {
      title: "Nomad Market",
      start: NOW + 2 * HOUR,
      end: NOW + 5 * HOUR,
      place: "4Seas Nimman",
      about: "",
      src: { from: "sola", id: "99", gid: "4seas" },
      image: "https://images.example.org/nomad-market.webp",
    },
  });

  // Another event carries a `coverFile` blob directly on `ev/event`, with zero archive items yet.
  const coverCid = Cid.parse(`bafyrei${"a".repeat(52)}`);
  device.seed("did:zu:host", {
    type: "ev/event",
    key: "sandbox",
    to: CITY,
    body: {
      title: "Nimman Innovation Sandbox",
      start: NOW - 2 * HOUR,
      end: NOW + HOUR,
      place: "Main Space",
      about: "",
      coverFile: { $type: "blob", ref: coverCid, mime: "image/webp", size: 2048 },
    },
  });

  device.online(true);
  await device.settle();
  const p = model.sources.plaza.getSnapshot();
  const byTitle = new Map(p.events.map((e) => [e.title, e]));
  expect(byTitle.get("Nomad Market")?.photos[0]?.url).toBe("https://images.example.org/nomad-market.webp");
  expect(byTitle.get("Nomad Market")?.shown).toBe(true);
  expect(byTitle.get("Nimman Innovation Sandbox")?.photos[0]?.cid).toBe(coverCid.toString());
  expect(p.coming.map((e) => e.title)).toContain("Nomad Market");
});

test("reference stability: unchanged slices keep identical references and never re-call city.refresh", async () => {
  const device = seeded();
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  const first = model.sources.plaza.getSnapshot();

  device.online(true);
  await device.settle();
  expect(model.sources.plaza.getSnapshot()).toBe(first);
  expect(refresh).not.toHaveBeenCalled();

  device.seed("did:zu:res", photo("p2", "did:zu:host~开幕论坛", "bafkreiopen2", NOW));
  device.online(true);
  await device.settle();
  const next = model.sources.plaza.getSnapshot();
  expect(next).not.toBe(first);
  expect(next.events[0]).not.toBe(first.events[0]);
  expect(next.events[1]).toBe(first.events[1]);
  expect(next.residents).toBe(first.residents);
  expect(next.coming).toBe(first.coming);
  expect(refresh).not.toHaveBeenCalled();
});

test("curation: pinning promotes to front, hiding removes only that event while new events still auto-appear; non-office ignored", async () => {
  const device = seeded();
  device.seed("did:zu:mallory", { type: "plaza/show", key: "did:zu:host~开幕论坛", to: CITY, body: { on: false } });
  device.seed("did:zu:host", event("圆桌夜谈", NOW - 2 * DAY));
  device.seed("did:zu:res", photo("p-round", "did:zu:host~圆桌夜谈", "bafkreiround"));

  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  expect(model.sources.plaza.getSnapshot().events.map((e) => [e.title, e.shown, e.pinned])).toEqual([
    ["开幕论坛", true, false],
    ["圆桌夜谈", true, false],
    ["读书会", true, false],
  ]);

  // Curator pins 圆桌夜谈 to lead the showcase, and hides 读书会.
  expect(await model.pin("did:zu:host~圆桌夜谈", true)).toBe(true);
  expect(await model.show("did:zu:host~读书会", false)).toBe(true);
  expect(model.sources.plaza.getSnapshot().events.map((e) => [e.title, e.shown, e.pinned])).toEqual([
    ["圆桌夜谈", true, true],
    ["开幕论坛", true, false],
    ["读书会", false, false],
  ]);

  // A brand-new event arrives later: it STILL shows automatically without needing a curator click.
  device.seed("did:zu:host", event("新峰会", NOW - 30 * 60_000));
  device.seed("did:zu:res", photo("p-new", "did:zu:host~新峰会", "bafkreinew"));
  device.online(true);
  await device.settle();
  expect(model.sources.plaza.getSnapshot().events.map((e) => [e.title, e.shown, e.pinned])).toEqual([
    ["圆桌夜谈", true, true],
    ["新峰会", true, false],
    ["开幕论坛", true, false],
    ["读书会", false, false],
  ]);

  // Ordinary resident cannot curate.
  const resident = seeded("did:zu:res", []);
  const theirs = resident.model<PlazaModel>("plaza");
  resident.online(true);
  await resident.settle();
  expect(theirs.sources.plaza.getSnapshot().mine).toBe(false);
  expect(await theirs.show("did:zu:host~读书会", false)).toBe(false);
  expect(await theirs.pin("did:zu:host~开幕论坛", true)).toBe(false);
});

test("offline local-first: reads local showcase and keeps pending curation records until back online", async () => {
  const device = seeded("did:zu:host", ["curator"], true);
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  expect(model.sources.plaza.getSnapshot().events.map((e) => e.title)).toEqual(["开幕论坛", "读书会"]);

  expect(await model.pin("did:zu:host~开幕论坛", true)).toBe(true);
  expect(device.records("plaza/show").map((r) => [r.header.key, r.pending])).toEqual([["did:zu:host~开幕论坛", true]]);
  expect(model.sources.plaza.getSnapshot().events[0]?.pinned).toBe(true);

  device.online(true);
  await device.settle();
  expect(device.records("plaza/show").map((r) => r.pending ?? false)).toEqual([false]);
});

test("scraped link thumbnails, hidden photos, and private files never pollute showcase photos", async () => {
  const device = start(plaza, { me: "did:zu:res", residents: ["did:zu:host", "did:zu:res"], now: NOW });
  device.office("curator", ["did:zu:host"]);
  device.seed("did:zu:host", event("市集", NOW - DAY));
  const evRef = "did:zu:host~市集";
  device.seed("did:zu:res", photo("ok", evRef, "bafkreigood"));
  device.seed("did:zu:res", photo("hid", evRef, "bafkreihid"));
  device.seed("did:zu:host", { type: "arc/hide", key: "did:zu:res~hid", to: CITY, body: {} });
  device.seed("did:zu:res", photo("priv", evRef, "bafkreipriv", NOW - HOUR, { private: true }));
  // Link card scrape (e.g. login wall screenshot) is excluded from showcase visual frames.
  device.seed("did:zu:res", {
    type: "arc/item",
    key: "l1",
    to: CITY,
    at: NOW - HOUR,
    body: {
      kind: "link",
      title: "Log in",
      url: "https://example.com/post",
      event: evRef,
      pic: { cid: "bafkreiloginwall", type: "image/webp", size: 99, w: 640, h: 400 },
    },
  });

  const model = device.model<PlazaModel>("plaza");
  device.online(true);
  await device.settle();
  const [ev] = model.sources.plaza.getSnapshot().events;
  expect(ev?.photos.map((p) => p.cid)).toEqual(["bafkreigood"]);
});

test("helpers normalize city brand and concise resident role cleanly", () => {
  expect(displayCityName("Zuzalu ChiangMai", "本城")).toBe("ZuChiangMai");
  expect(displayCityName("zuzalu chiang mai", "本城")).toBe("ZuChiangMai");
  expect(displayCityName("Xenoria", "本城")).toBe("Xenoria");
  expect(conciseRole(undefined, "复旦大学历史地理学博士。以地理读历史。")).toBe("复旦大学历史地理学博士");
});
