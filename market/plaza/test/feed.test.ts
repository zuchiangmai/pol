// What 广场 hands to the view that came with pol (V0.2's wall): read from the
// records, answered at once, and changed only by someone in office.

import { start, typesAsked } from "@pol/app-kit/testing";
import type { PlazaApi } from "@pol/app-kit/views/plaza";
import { expect, test } from "vitest";
import { snip } from "../src/feed.ts";
import * as plaza from "../src/index.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};
const event = (title: string, start: number) => ({
  type: "ev/event",
  key: title,
  to: CITY,
  body: { title, start, end: start + 2 * HOUR, place: "屋顶", about: "" },
});
const item = (key: string, at: number, body: Record<string, string>) => ({ type: "arc/item", key, to: CITY, at, body });

const apiOn = (device: ReturnType<typeof start>): PlazaApi => {
  const shown = device.shown();
  expect(shown?.view).toBe("plaza");
  return shown?.api as PlazaApi;
};

/** A curator who hosted four events; a resident added material to two of them. */
function seeded() {
  const device = start(plaza, { me: "did:zu:host", roles: ["curator"], residents: ["did:zu:host", "did:zu:res"], now: NOW });
  device.seed("did:zu:host", event("读书会", NOW - 3 * DAY));
  device.seed("did:zu:host", event("观星夜", NOW - DAY));
  device.seed("did:zu:host", event("正在开", NOW - HOUR));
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

test("the wall answers at once, from what it has read: the city, what is coming, one band per event with material", async () => {
  const device = seeded();
  const api = apiOn(device);
  // Before anything is read: no city, nothing to show, and no waiting.
  expect(api.view()).toMatchObject({ city: null, soon: [], bands: [], mine: false });

  let changes = 0;
  api.watch(() => changes++);
  const close = api.open();
  await settle();
  close();
  expect(changes).toBeGreaterThan(0);
  // Of what the city keeps from V0.2, the wall asks for the events, the archive's items, and the takes with their
  // parts (how long each runs): no transcript, no card.
  expect(typesAsked(device, "v02-")).toEqual(["v02-arc/item", "v02-ev/*", "v02-tape/part", "v02-tape/take"]);

  const state = api.view();
  // The same answer while nothing changed: the view does not draw again for nothing.
  expect(api.view()).toBe(state);
  expect(state.city).toEqual({ id: CITY, name: "本城", count: 2 });
  expect(state.mine).toBe(true);
  // Coming up: the one going on and the one next week, nearest first; the one a month away is not.
  expect(state.soon.map((s) => [s.title, s.phase, s.href])).toEqual([
    ["正在开", "due", "/events/did:zu:host~正在开"],
    ["下周的", "upcoming", "/events/did:zu:host~下周的"],
  ]);
  // Bands: latest start first; links before notes; the same link twice is one tile that says so.
  expect(state.bands.map((b) => [b.title, b.count, b.phase])).toEqual([
    ["观星夜", 2, "past"],
    ["读书会", 1, "past"],
  ]);
  const [stars, books] = state.bands;
  expect(stars?.mats.map((m) => [m.kind, m.title, m.n, m.body])).toEqual([
    ["link", "星图", 2, ""],
    ["text", "观后感", 1, "观后感"],
  ]);
  expect(books?.mats[0]).toMatchObject({ id: "did:zu:res~n1", kind: "text", body: "第三章 讲公地。", pic: "" });
  // Nothing chosen yet: every band is presented.
  expect([...state.marks]).toEqual([
    ["did:zu:host~观星夜", true],
    ["did:zu:host~读书会", true],
  ]);
});

test("a curator chooses what is presented; a resident cannot, and a show by someone out of office does not count", async () => {
  const device = seeded();
  device.seed("did:zu:mallory", { type: "plaza/show", key: "did:zu:host~读书会", to: CITY, body: {} });
  const api = apiOn(device);
  api.open();
  await settle();
  expect(api.view().marks.get("did:zu:host~观星夜")).toBe(true);

  // Leaving one out while nothing is chosen chooses all the others.
  expect(await api.show("did:zu:host~观星夜", false)).toBe(true);
  expect(
    device
      .records("plaza/show")
      .filter((r) => r.header.by === "did:zu:host")
      .map((r) => r.header.key),
  ).toEqual(["did:zu:host~读书会"]);
  expect([...api.view().marks]).toEqual([
    ["did:zu:host~观星夜", false],
    ["did:zu:host~读书会", true],
  ]);

  expect(await api.show("did:zu:host~观星夜", true)).toBe(true);
  expect(api.view().marks.get("did:zu:host~观星夜")).toBe(true);
  expect(await api.show("did:zu:host~读书会", false)).toBe(true);
  expect([...api.view().marks]).toEqual([
    ["did:zu:host~观星夜", true],
    ["did:zu:host~读书会", false],
  ]);

  device.as("did:zu:res");
  api.open();
  await settle();
  expect(api.view().mine).toBe(false);
  const before = device.records("plaza/show").length;
  expect(await api.show("did:zu:host~读书会", true)).toBe(false);
  expect(device.records("plaza/show")).toHaveLength(before);
});

test("a note's text is cut as V0.2's wall cuts it", () => {
  expect(snip("  一  二\n三 ", 260)).toBe("一 二 三");
  expect(snip("一二三四", 2)).toBe("一二…");
});

test("the archive's pictures and documents are on the wall by their CIDs, less what was hidden or put away; the event's zone is read", async () => {
  const device = start(plaza, { me: "did:zu:res", residents: ["did:zu:host", "did:zu:res"], now: NOW });
  device.office("curator", ["did:zu:host"]);
  device.office("coordinator", ["did:zu:coord"]);
  device.seed("did:zu:host", { ...event("市集", NOW - DAY), body: { ...event("市集", NOW - DAY).body, tz: "Asia/Bangkok" } });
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
  const api = apiOn(device);
  api.open();
  await settle();
  const [band] = api.view().bands;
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
  const api = apiOn(device);
  api.open();
  await settle();
  const [band] = api.view().bands;
  expect(band?.mats.map((m) => [m.id, m.kind, m.dur, m.body, m.url])).toEqual([
    ["did:zu:res~tape-t1", "audio", 360_000, "", ""],
    ["did:zu:res~l1", "link", 0, "", "https://example.org/walk"],
    ["did:zu:res~tape-gone", "text", 0, "时长 01:00", ""],
  ]);
});
