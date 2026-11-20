// 广场's model, driven as its interface plugin drives it: its source read from
// the records on this device, the same reference while nothing changed, and
// changed only by someone in office. Records are seeded right after the app
// starts: its first reading waits for the city first, so they are there when
// it reads them. The city it reads first is the one it asked for as it came
// up: offices said after that, and records seeded after it read, reach it
// when what waited is delivered (online), as records arrive on a device.

import { readingsAsked, start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { snip } from "../src/feed.ts";
import * as plaza from "../src/index.ts";
import type { PlazaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const event = (title: string, start: number, more: Record<string, unknown> = {}) => ({
  type: "ev/event",
  key: title,
  to: CITY,
  body: { title, start, end: start + 2 * HOUR, place: "屋顶", about: "", ...more },
});
const item = (key: string, at: number, body: Record<string, string>) => ({ type: "arc/item", key, to: CITY, at, body });

/** A curator who hosted five events; a resident added material to two of them. */
function seeded(me = "did:zu:host", roles: readonly ("curator" | "coordinator")[] = ["curator"], offline = false) {
  const device = start(plaza, { me, roles, residents: ["did:zu:host", "did:zu:res"], now: NOW, offline });
  if (me !== "did:zu:host") device.office("curator", ["did:zu:host"]);
  device.seed("did:zu:host", event("读书会", NOW - 3 * DAY));
  device.seed("did:zu:host", event("观星夜", NOW - DAY, { state: "ended" }));
  device.seed("did:zu:host", event("正在开", NOW - HOUR, { tz: "Asia/Shanghai" }));
  device.seed("did:zu:host", event("下周的", NOW + 7 * DAY));
  device.seed("did:zu:host", event("太远的", NOW + 30 * DAY));
  device.seed(
    "did:zu:res",
    item("n1", NOW - 2 * DAY, { kind: "note", title: "读书笔记", text: "第三章\n讲公地。", event: "did:zu:host~读书会" }),
  );
  device.seed(
    "did:zu:res",
    item("l1", NOW - 3 * HOUR, { kind: "link", title: "星图", url: "https://example.org/sky", event: "did:zu:host~观星夜" }),
  );
  device.seed(
    "did:zu:res",
    item("l2", NOW - 2 * HOUR, { kind: "link", title: "星图", url: "https://example.org/sky", event: "did:zu:host~观星夜" }),
  );
  device.seed("did:zu:res", item("n2", NOW - HOUR, { kind: "note", title: "观后感", text: "", event: "did:zu:host~观星夜" }));
  return device;
}

test("the plaza is read from the records here: the city, the events still to end, one band per event with material", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  // Before anything is read: no city, nothing to show, and no waiting.
  expect(model.sources.plaza.getSnapshot()).toEqual({ city: null, coming: [], bands: [], mine: false });
  let changes = 0;
  model.sources.plaza.subscribe(() => changes++);
  await device.settle();
  expect(changes).toBe(1);
  // Of what the city keeps from V0.2, the plaza asks for the events, the archive's items, and the takes with their
  // parts (how long each runs): no transcript, no card.
  expect(readingsAsked(device, CITY)).toEqual(["arc/item", "ev/*", "tape/part", "tape/take"]);

  const p = model.sources.plaza.getSnapshot();
  expect(p.city).toEqual({ id: CITY, name: "本城", count: 2 });
  expect(p.mine).toBe(true);
  // Still to end, soonest first: the one going on, next week's, the one a month away; the page picks what comes next.
  expect(p.coming.map((e) => [e.title, e.tz, e.state, e.href])).toEqual([
    ["正在开", "Asia/Shanghai", "", "/events/did:zu:host~正在开"],
    ["下周的", "", "", "/events/did:zu:host~下周的"],
    ["太远的", "", "", "/events/did:zu:host~太远的"],
  ]);
  // Bands: latest start first, with what a host pressed; links before notes; the same link twice is one that says so.
  expect(p.bands.map((b) => [b.title, b.count, b.state, b.shown])).toEqual([
    ["观星夜", 2, "ended", true],
    ["读书会", 1, "", true],
  ]);
  const [stars, books] = p.bands;
  expect(stars?.mats.map((m) => [m.kind, m.title, m.n, m.body])).toEqual([
    ["link", "星图", 2, ""],
    ["text", "观后感", 1, "观后感"],
  ]);
  expect(books?.mats[0]).toMatchObject({ id: "did:zu:res~n1", kind: "text", body: "第三章 讲公地。", pic: "" });
});

test("reading again reads this device alone, and a plaza that did not change is the same plaza; a band that did not change is the same band", async () => {
  const device = seeded();
  // The first reading, as the app came up, asked the host for the city's chain; from here on none asks.
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const settled = vi.spyOn(device.ctx.city, "settled");
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  const first = model.sources.plaza.getSnapshot();

  // The records changed (what waited was delivered): read again, from here, and nothing on the plaza changed.
  device.online(true);
  await device.settle();
  expect(model.sources.plaza.getSnapshot()).toBe(first);
  expect(refresh).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalled();

  // A new note on one event: that band is new, the other is the same, and so are the city and what is coming.
  device.seed("did:zu:res", item("n3", NOW, { kind: "note", title: "又一篇", text: "x", event: "did:zu:host~读书会" }));
  device.online(true);
  await device.settle();
  const next = model.sources.plaza.getSnapshot();
  expect(next).not.toBe(first);
  expect(next.bands[1]).not.toBe(first.bands[1]);
  expect(next.bands[0]).toBe(first.bands[0]);
  expect(next.city).toBe(first.city);
  expect(next.coming).toBe(first.coming);
  expect(refresh).not.toHaveBeenCalled();
});

test("a curator chooses what is presented; a resident cannot, and a show by someone out of office does not count", async () => {
  const device = seeded();
  device.seed("did:zu:mallory", { type: "plaza/show", key: "did:zu:host~读书会", to: CITY, body: {} });
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  const shown = (): [string, boolean][] => model.sources.plaza.getSnapshot().bands.map((b) => [b.title, b.shown]);
  expect(shown()).toEqual([
    ["观星夜", true],
    ["读书会", true],
  ]);

  // Leaving one out while nothing is chosen chooses all the others.
  expect(await model.show("did:zu:host~观星夜", false)).toBe(true);
  expect(
    device
      .records("plaza/show")
      .filter((r) => r.header.by === "did:zu:host")
      .map((r) => [r.header.key, r.header.to, r.body]),
  ).toEqual([["did:zu:host~读书会", CITY, {}]]);
  expect(shown()).toEqual([
    ["观星夜", false],
    ["读书会", true],
  ]);

  expect(await model.show("did:zu:host~观星夜", true)).toBe(true);
  expect(await model.show("did:zu:host~读书会", false)).toBe(true);
  expect(shown()).toEqual([
    ["观星夜", true],
    ["读书会", false],
  ]);
  // Taking back the last show: nothing is chosen, and every band is presented again.
  expect(await model.show("did:zu:host~观星夜", false)).toBe(true);
  expect(device.records("plaza/show").filter((r) => r.header.by === "did:zu:host")).toEqual([]);
  expect(shown()).toEqual([
    ["观星夜", true],
    ["读书会", true],
  ]);

  const resident = seeded("did:zu:res", []);
  const theirs = resident.model<PlazaModel>("plaza");
  resident.online(true);
  await resident.settle();
  expect(theirs.sources.plaza.getSnapshot().mine).toBe(false);
  expect(await theirs.show("did:zu:host~读书会", false)).toBe(false);
  expect(resident.records("plaza/show")).toEqual([]);
});

test("a show someone else in office signed stays: only its signer takes it back", async () => {
  const device = seeded("did:zu:coord", ["coordinator"]);
  device.seed("did:zu:host", { type: "plaza/show", key: "did:zu:host~读书会", to: CITY, body: {} });
  const model = device.model<PlazaModel>("plaza");
  device.online(true);
  await device.settle();
  expect(model.sources.plaza.getSnapshot().bands.map((b) => [b.title, b.shown])).toEqual([
    ["观星夜", false],
    ["读书会", true],
  ]);
  expect(await model.show("did:zu:host~读书会", false)).toBe(false);
  expect(device.records("plaza/show").map((r) => r.header.by)).toEqual(["did:zu:host"]);
});

test("with no way to the city the plaza is read from what this device holds, and a curator's choice is kept here and waits", async () => {
  const device = seeded("did:zu:host", ["curator"], true);
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  expect(model.sources.plaza.getSnapshot().bands.map((b) => b.title)).toEqual(["观星夜", "读书会"]);

  expect(await model.show("did:zu:host~读书会", true)).toBe(true);
  expect(device.records("plaza/show").map((r) => [r.header.key, r.pending])).toEqual([["did:zu:host~读书会", true]]);
  expect(model.sources.plaza.getSnapshot().bands.map((b) => [b.title, b.shown])).toEqual([
    ["观星夜", false],
    ["读书会", true],
  ]);

  device.online(true);
  await device.settle();
  expect(device.records("plaza/show").map((r) => r.pending ?? false)).toEqual([false]);
});

test("a note's text is cut as V0.2's wall cuts it", () => {
  expect(snip("  一  二\n三 ", 260)).toBe("一 二 三");
  expect(snip("一二三四", 2)).toBe("一二…");
});

test("the archive's pictures and documents are on the wall by their CIDs, less what was hidden or put away; the event's zone is read", async () => {
  const device = start(plaza, { me: "did:zu:res", residents: ["did:zu:host", "did:zu:res"], now: NOW });
  device.office("curator", ["did:zu:host"]);
  device.office("coordinator", ["did:zu:coord"]);
  device.seed("did:zu:host", event("市集", NOW - DAY, { tz: "Asia/Bangkok" }));
  const file = (key: string, body: Record<string, unknown>) => ({
    type: "arc/file",
    key,
    to: CITY,
    at: NOW - HOUR,
    body: { event: "did:zu:host~市集", ...body },
  });
  device.seed(
    "did:zu:res",
    file("p1", { kind: "image", title: "摊位", file: { cid: "bafkreistall", type: "image/jpeg", size: 9 }, w: 800, h: 600 }),
  );
  device.seed(
    "did:zu:res",
    file("d1", {
      kind: "file",
      title: "介绍",
      file: { cid: "bafkreideck", type: "application/pdf", size: 9 },
      pages: 12,
      cover: { cid: "bafkreipage", type: "image/webp", size: 3, w: 640, h: 360 },
    }),
  );
  // Hidden by a curator, put away by its author, kept to its author: none of these is on the wall.
  device.seed("did:zu:res", file("p2", { kind: "image", title: "藏起来", file: { cid: "bafkreihid", type: "image/png", size: 1 } }));
  device.seed("did:zu:host", { type: "arc/hide", key: "did:zu:res~p2", to: CITY, body: {} });
  device.seed("did:zu:res", file("p3", { kind: "image", title: "收起来", file: { cid: "bafkreiaway", type: "image/png", size: 1 } }));
  device.seed("did:zu:res", { type: "arc/mark", key: "did:zu:res~p3", to: CITY, body: { to: "drop" } });
  device.seed(
    "did:zu:res",
    file("p4", { kind: "image", title: "自己看", private: true, file: { cid: "bafkreimine", type: "image/png", size: 1 } }),
  );
  // A link with its card picture.
  device.seed("did:zu:res", {
    type: "arc/item",
    key: "l1",
    to: CITY,
    at: NOW - HOUR,
    body: {
      kind: "link",
      title: "报道",
      url: "https://example.org/n",
      site: "例报",
      event: "did:zu:host~市集",
      pic: { cid: "bafkreicard", type: "image/png", size: 2, w: 1200, h: 630 },
    },
  });
  const model = device.model<PlazaModel>("plaza");
  device.online(true);
  await device.settle();
  const [band] = model.sources.plaza.getSnapshot().bands;
  expect(band?.tz).toBe("Asia/Bangkok");
  expect(band?.mats.map((m) => [m.kind, m.title, m.pic, m.picType, m.w, m.h, m.pages, m.site])).toEqual([
    ["image", "摊位", "bafkreistall", "image/jpeg", 800, 600, 0, ""],
    ["file", "介绍", "bafkreipage", "image/webp", 640, 360, 12, ""],
    ["link", "报道", "bafkreicard", "image/png", 1200, 630, 0, "例报"],
  ]);
});

test("录制's note for a take is a recording with the take's length, not a note of the recorder's words; a link carries its address", async () => {
  const device = start(plaza, { me: "did:zu:res", residents: ["did:zu:host", "did:zu:res"], now: NOW });
  device.office("curator", ["did:zu:host"]);
  device.seed("did:zu:host", event("夜谈", NOW - DAY));
  const ev = "did:zu:host~夜谈";
  device.seed("did:zu:res", {
    type: "tape/take",
    key: "t1",
    to: CITY,
    body: { event: ev, title: "夜谈", start: NOW - DAY, end: NOW - DAY + HOUR },
  });
  // Two files of the take: it runs to the end of the second, six minutes.
  for (const [n, t0] of [
    [0, 0],
    [1, 300_000],
  ] as const)
    device.seed("did:zu:res", {
      type: "tape/part",
      key: `t1-p${n}`,
      to: CITY,
      body: { take: "did:zu:res~t1", n, file: `f${n}`, size: 1, t0, dur: n === 0 ? 300_000 : 60_000, mime: "audio/webm", lv: "" },
    });
  device.seed(
    "did:zu:res",
    item("tape-t1", NOW - DAY + HOUR, { kind: "note", title: "录音 · 夜谈", text: "11月17日 12:00 · 时长 06:00", event: ev }),
  );
  // A note at a tape- key with no take behind it stays a note.
  device.seed("did:zu:res", item("tape-gone", NOW - DAY + HOUR, { kind: "note", title: "录音 · 别的", text: "时长 01:00", event: ev }));
  device.seed(
    "did:zu:res",
    item("l1", NOW - DAY + HOUR, { kind: "link", title: "walkthrough", url: "https://example.org/walk", event: ev }),
  );
  const model = device.model<PlazaModel>("plaza");
  device.online(true);
  await device.settle();
  const [band] = model.sources.plaza.getSnapshot().bands;
  expect(band?.mats.map((m) => [m.id, m.kind, m.dur, m.body, m.url])).toEqual([
    ["did:zu:res~tape-t1", "audio", 360_000, "", ""],
    ["did:zu:res~l1", "link", 0, "", "https://example.org/walk"],
    ["did:zu:res~tape-gone", "text", 0, "时长 01:00", ""],
  ]);
});
