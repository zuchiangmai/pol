import { readingsAsked, start } from "@pol/app-kit/testing";
import { Cid } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { conciseRole, displayCityName } from "../src/feed.ts";
import * as plaza from "../src/index.ts";
import { DEFAULT_CONFIG, type PlazaModel } from "../src/model.ts";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "../src/units.ts";
import { soonOf } from "../src/when.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OLD_HOST = "a".repeat(64);
const OLD_AUTHOR = "b".repeat(64);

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

test("a transcript and a recording with the same local key keep their own authors and titles", async () => {
  const device = seeded();
  const target = "did:zu:host~Discussion";
  const at = NOW - 2 * DAY;
  device.seed("did:zu:host", event("Discussion", at));
  device.seed("did:zu:res", {
    type: "tape/take",
    key: "opening",
    to: CITY,
    at,
    body: {
      event: target,
      title: "Audio session",
      start: at,
      parts: [{ n: 0, file: "bafkreiaudio1", size: 1000, t0: 0, dur: 600_000, mime: "audio/webm", lv: "44" }],
    },
  });
  device.seed("did:zu:host", item("tape-opening", at, { kind: "transcript", title: "Written session", text: "Hello", event: target }));
  await device.settle();
  const events = device.model<PlazaModel>("plaza").sources.plaza.getSnapshot().events;
  const session = events.find((row) => row.title === "Discussion");
  expect(session?.materials?.map((m) => [m.kind, m.title])).toEqual([
    ["audio", "Audio session"],
    ["transcript", "Written session"],
  ]);
  device.dispose();
});

test("showcase folds city metrics, normalizes ZuChiangMai, extracts clean photos, and lists resident creators automatically", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  expect(model.sources.plaza.getSnapshot()).toEqual({
    loaded: false,
    city: null,
    config: DEFAULT_CONFIG,
    coming: [],
    events: [],
    residents: [],
    mine: false,
  });

  await device.settle();
  expect(readingsAsked(device, CITY)).toEqual(["arc/*", "ev/*", "garden/name", "pol/city", "site/*", "tape/*"]);

  const p = model.sources.plaza.getSnapshot();
  expect(p.city).toEqual({
    id: CITY,
    name: "ZuChiangMai",
    count: 2,
    eventsTotal: 4,
    worksTotal: 3,
  });
  expect(p.config).toEqual(DEFAULT_CONFIG);
  expect(p.mine).toBe(true);
  expect(p.coming.map((e) => [e.title, e.tz])).toEqual([
    ["正在开", "Asia/Bangkok"],
    ["下周的", ""],
  ]);
  expect(p.events.map((e) => [e.title, e.realPhotos, e.count, e.shown, e.pinned])).toEqual([
    ["开幕论坛", 1, 1, true, false],
    ["读书会", 0, 1, false, false],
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

test("each photo and note on the showcase says who shared it, by the name on their card", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  const events = model.sources.plaza.getSnapshot().events;
  expect(events.find((e) => e.title === "开幕论坛")?.photos.map((p) => [p.id, p.who])).toEqual([["did:zu:res~p1", "Andy"]]);
  expect(events.find((e) => e.title === "读书会")?.materials?.map((m) => [m.kind, m.title, m.who])).toEqual([["text", "读书笔记", "Andy"]]);
  expect(events.every((e) => e.recordings === undefined)).toBe(true);
});

test("V0.2 arc/file photos attach across re-imported Social Layer events via v02.here", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();

  device.seed("did:zu:host", { type: "sola/auto", key: "4seas", to: CITY, body: { on: true, key: CITY } });
  device.seed(CITY, {
    type: "ev/event",
    key: "v02-ethcm",
    to: CITY,
    body: {
      title: "ETHChiangmai 2026 Opening",
      start: NOW - 5 * DAY,
      end: NOW - 5 * DAY + 3 * HOUR,
      place: "Shangri-La Chiang Mai",
      about: "",
      src: { from: "sola", id: "2026", gid: "4seas" },
      v02: { id: "v02ev1", at: NOW - 5 * DAY, by: OLD_HOST, key: "ethcm-open", from: ["v02ev1"], listed: true },
    },
  });
  device.seed(CITY, {
    type: "ev/event",
    key: "sola-2026",
    to: CITY,
    body: {
      title: "ETHChiangmai 2026 Opening",
      start: NOW - 5 * DAY,
      end: NOW - 5 * DAY + 3 * HOUR,
      place: "Shangri-La Chiang Mai",
      about: "",
      src: { from: "sola", id: "2026", gid: "4seas" },
    },
  });
  device.seed(CITY, {
    type: "arc/file",
    key: "v02-photo-1",
    to: CITY,
    at: NOW - 4 * DAY,
    body: {
      kind: "image",
      title: "Vitalik Keynote",
      event: `did:v02:${OLD_HOST}~ethcm-open`,
      file: { cid: "bafkreiethcmkeynote", type: "image/webp", size: 4096 },
      w: 1600,
      h: 1067,
      v02: { id: "v02pic1", at: NOW - 4 * DAY, by: OLD_AUTHOR, key: "vitalik", from: ["v02pic1"] },
    },
  });

  device.online(true);
  await device.settle();
  const ethcm = model.sources.plaza.getSnapshot().events.find((e) => e.title === "ETHChiangmai 2026 Opening");
  expect(ethcm?.id).toBe(`${CITY}~sola-2026`);
  expect(ethcm?.realPhotos).toBe(1);
  expect(ethcm?.photos[0]?.cid).toBe("bafkreiethcmkeynote");
  expect(ethcm?.shown).toBe(true);
});

test("recurring flyers & smart configuration: excludes future flyers, deduplicates recurring series, and supports covers/series-hide", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();

  device.seed("did:zu:host", { type: "sola/auto", key: "4seas", to: CITY, body: { on: true, key: CITY } });
  const langEvent = (key: string, start: number, solaId: string) => ({
    type: "ev/event",
    key,
    to: CITY,
    body: {
      title: "Language & Culture Exchange",
      start,
      end: start + 2 * HOUR,
      place: "Event Space - 1st Floor 4Seas Nimman",
      about: "",
      src: { from: "sola", id: solaId, gid: "4seas" },
      image: "https://images.example.org/every-friday-flyer.webp",
    },
  });
  device.seed(CITY, langEvent("lang-past-2", NOW - 9 * DAY, "101"));
  device.seed(CITY, langEvent("lang-past-1", NOW - 2 * DAY, "102"));
  device.seed(CITY, langEvent("lang-next-1", NOW + 5 * DAY, "103"));
  device.seed(CITY, langEvent("lang-next-2", NOW + 12 * DAY, "104"));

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

  const snap1 = model.sources.plaza.getSnapshot();
  expect(snap1.events.filter((e) => e.shown).map((e) => e.title)).toEqual(["开幕论坛"]);
  const soonTitles = soonOf(snap1.coming, NOW, snap1.config.dedup).map((e) => e.title);
  expect(soonTitles.filter((t) => t === "Language & Culture Exchange")).toHaveLength(1);

  expect((await model.commands.configure.run({ media: "covers" })).ok).toBe(true);
  const snap2 = model.sources.plaza.getSnapshot();
  expect(snap2.config.media).toBe("covers");
  expect(snap2.events.filter((e) => e.shown).map((e) => [e.id, e.title])).toEqual([
    ["did:zu:host~开幕论坛", "开幕论坛"],
    ["did:zu:host~sandbox", "Nimman Innovation Sandbox"],
    [`${CITY}~lang-past-1`, "Language & Culture Exchange"],
  ]);

  expect((await model.commands.present.run({ id: `${CITY}~lang-past-1`, on: false, hideSeries: true })).ok).toBe(true);
  const snap3 = model.sources.plaza.getSnapshot();
  expect(snap3.events.filter((e) => e.shown).map((e) => e.title)).toEqual(["开幕论坛", "Nimman Innovation Sandbox"]);
  expect(snap3.coming.some((e) => e.title === "Language & Culture Exchange")).toBe(false);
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
  expect(next.config).toBe(first.config);
  expect(next.residents).toBe(first.residents);
  expect(next.coming).toBe(first.coming);
  expect(refresh).not.toHaveBeenCalled();
});

test("curation, manual mode, and Hero Bento pin ordering; non-office ignored", async () => {
  const device = seeded("did:zu:host", ["coordinator"]);
  device.seed("did:zu:mallory", { type: "plaza/show", key: "did:zu:host~开幕论坛", to: CITY, body: { on: false } });
  device.seed("did:zu:host", event("圆桌夜谈", NOW - 2 * DAY));
  device.seed("did:zu:res", photo("p-round", "did:zu:host~圆桌夜谈", "bafkreiround"));

  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  expect(model.sources.plaza.getSnapshot().events.map((e) => [e.title, e.shown, e.pinned])).toEqual([
    ["开幕论坛", true, false],
    ["圆桌夜谈", true, false],
    ["读书会", false, false],
  ]);

  expect((await model.commands.pin.run({ id: "did:zu:host~圆桌夜谈", on: true })).ok).toBe(true);
  expect((await model.commands.pin.run({ id: "did:zu:host~开幕论坛", on: true })).ok).toBe(true);
  expect(
    model.sources.plaza
      .getSnapshot()
      .events.filter((e) => e.pinned)
      .map((e) => [e.title, e.pinOrder]),
  ).toEqual([
    ["开幕论坛", 1],
    ["圆桌夜谈", 2],
  ]);

  expect((await model.commands.movePin.run({ id: "did:zu:host~圆桌夜谈", direction: "up" })).ok).toBe(true);
  expect(
    model.sources.plaza
      .getSnapshot()
      .events.filter((e) => e.pinned)
      .map((e) => [e.title, e.pinOrder]),
  ).toEqual([
    ["圆桌夜谈", 1],
    ["开幕论坛", 2],
  ]);

  device.seed("did:zu:host", event("新峰会", NOW - 30 * 60_000));
  device.seed("did:zu:res", photo("p-new", "did:zu:host~新峰会", "bafkreinew"));
  device.online(true);
  await device.settle();
  expect(model.sources.plaza.getSnapshot().events.find((e) => e.title === "新峰会")?.shown).toBe(true);

  expect((await model.commands.configure.run({ mode: "manual" })).ok).toBe(true);
  expect(
    model.sources.plaza
      .getSnapshot()
      .events.filter((e) => e.shown)
      .map((e) => e.title),
  ).toEqual(["圆桌夜谈", "开幕论坛"]);

  const resident = seeded("did:zu:res", []);
  const theirs = resident.model<PlazaModel>("plaza");
  resident.online(true);
  await resident.settle();
  expect(theirs.sources.plaza.getSnapshot().mine).toBe(false);
  expect((await theirs.commands.present.run({ id: "did:zu:host~读书会", on: false })).ok).toBe(false);
  expect((await theirs.commands.pin.run({ id: "did:zu:host~开幕论坛", on: true })).ok).toBe(false);
  expect((await theirs.commands.movePin.run({ id: "did:zu:host~开幕论坛", direction: "up" })).ok).toBe(false);
  expect((await theirs.commands.configure.run({ mode: "manual" })).ok).toBe(false);
});

test("offline local-first: reads local showcase and keeps pending curation records until back online", async () => {
  const device = seeded("did:zu:host", ["curator"], true);
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  expect(model.sources.plaza.getSnapshot().events.map((e) => e.title)).toEqual(["开幕论坛", "读书会"]);

  expect((await model.commands.pin.run({ id: "did:zu:host~开幕论坛", on: true })).ok).toBe(true);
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

test("helpers normalize city brand, venue-suffixed series keys, and concise resident role cleanly", () => {
  expect(displayCityName("Zuzalu ChiangMai", "本城")).toBe("ZuChiangMai");
  expect(displayCityName("zuzalu chiang mai", "本城")).toBe("ZuChiangMai");
  expect(displayCityName("Xenoria", "本城")).toBe("Xenoria");
  expect(conciseRole(undefined, "复旦大学历史地理学博士。以地理读历史。")).toBe("复旦大学历史地理学博士");
});

test("arc/deck presentation covers count as Archive visuals and @-venue clones deduplicate", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();

  device.seed("did:zu:host", event("ETHChiangmai 2025", NOW - 10 * DAY));
  device.seed(CITY, {
    type: "arc/deck",
    key: "v02-deck-1",
    to: CITY,
    at: NOW - 9 * DAY,
    body: {
      title: "Slides · Khun Bam (depa)",
      pages: 9,
      cover: { cid: "bafkreidepacover", type: "image/webp", size: 512, w: 1280, h: 720 },
      event: "did:zu:host~ETHChiangmai 2025",
      v02: { id: "v02deck1", at: NOW - 9 * DAY, by: OLD_AUTHOR, key: "depa", from: ["v02deck1"] },
    },
  });
  device.seed("did:zu:host", event("FIRE Meet", NOW - 4 * DAY));
  device.seed("did:zu:host", event("FIRE Meet @ 4Seas", NOW - 5 * DAY));
  device.seed("did:zu:res", photo("fire1", "did:zu:host~FIRE Meet", "bafkreifire1"));
  device.seed("did:zu:res", photo("fire2", "did:zu:host~FIRE Meet @ 4Seas", "bafkreifire2"));

  device.online(true);
  await device.settle();
  const shown = model.sources.plaza.getSnapshot().events.filter((e) => e.shown);
  expect(shown.find((e) => e.title === "ETHChiangmai 2025")?.photos[0]?.cid).toBe("bafkreidepacover");
  expect(shown.filter((e) => e.title.startsWith("FIRE Meet"))).toHaveLength(1);
});

test("first-uploaded photo leads by default, setCover promotes any photo, and residentsOf filters to personal websites", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();

  device.seed("did:zu:res", photo("p2", "did:zu:host~开幕论坛", "bafkreiopen2", NOW));
  device.seed("did:zu:host", { type: "site/card", key: "card", to: CITY, at: NOW, body: { name: "Naitong Zhang", bio: "", links: [] } });
  device.seed("did:zu:host", { type: "garden/name", key: "naitongzhang", to: CITY, at: NOW, body: {} });
  device.seed("did:zu:host", { type: "site/index", key: "site", to: CITY, at: NOW, body: { kind: "garden", root: "home" } });
  device.seed("did:zu:host", {
    type: "site/page",
    key: "home",
    to: CITY,
    at: NOW,
    body: { title: "Naitong Zhang", text: "# Naitong Zhang\n经济研究、写作与艺术\n独立经济研究者。", home: true },
  });
  device.seed("did:zu:res", { type: "site/card", key: "card", to: CITY, at: NOW + 1000, body: { name: "Test", bio: "", links: [] } });

  device.online(true);
  await device.settle();

  const snap1 = model.sources.plaza.getSnapshot();
  expect(snap1.events.find((e) => e.title === "开幕论坛")?.photos.map((p) => p.cid)).toEqual(["bafkreiopen1", "bafkreiopen2"]);
  expect(snap1.residents).toEqual([
    {
      did: "did:zu:host",
      name: "Naitong Zhang",
      role: "经济研究、写作与艺术",
      href: "/@naitongzhang",
      at: NOW,
    },
  ]);

  expect((await model.commands.setCover.run({ id: "did:zu:host~开幕论坛", cover: "bafkreiopen2" })).ok).toBe(true);
  expect(
    model.sources.plaza
      .getSnapshot()
      .events.find((e) => e.title === "开幕论坛")
      ?.photos.map((p) => p.cid),
  ).toEqual(["bafkreiopen2", "bafkreiopen1"]);
});

test("topic, organizer, and personal priority rules admit ETHChiangmai recording/cover events, Questions That Matter, and persist offline", async () => {
  const device = seeded("did:zu:host", ["coordinator"], true);
  device.seed("did:zu:host", { type: "sola/auto", key: "4seas", to: CITY, body: { on: true, key: CITY } });
  device.seed("did:zu:host", event("ETHChiangmai 2026 Opening", NOW - 4 * DAY));
  device.seed("did:zu:res", {
    type: "tape/take",
    key: "take-v",
    to: CITY,
    at: NOW - 4 * DAY + HOUR,
    body: {
      event: "did:zu:host~ETHChiangmai 2026 Opening",
      title: "ETHChiangmai 2026 Opening",
      start: NOW - 4 * DAY,
      parts: [{ n: 0, file: "bafkreivtalk", size: 2048, t0: 0, dur: 920_000, mime: "audio/webm", lv: "4488" }],
    },
  });
  device.seed("did:zu:res", {
    type: "arc/item",
    key: "tape-take-v",
    to: CITY,
    at: NOW - 4 * DAY + HOUR,
    body: {
      kind: "note",
      title: "Recording · Vitalik Buterin",
      event: "did:zu:host~ETHChiangmai 2026 Opening",
    },
  });
  device.seed("did:zu:res", {
    type: "tape/take",
    key: "take-full",
    to: CITY,
    at: NOW - 4 * DAY,
    body: {
      event: "did:zu:host~ETHChiangmai 2026 Opening",
      title: "ETHChiangmai 2026 Opening (full)",
      start: NOW - 4 * DAY,
      parts: [{ n: 0, file: "bafkreifull", size: 8192, t0: 0, dur: 14_047_000, mime: "audio/webm", lv: "2244" }],
    },
  });
  device.seed(CITY, {
    type: "ev/event",
    key: "sola-warmup",
    to: CITY,
    body: {
      title: "Get ready for ETHChiangmai!",
      start: NOW - 5 * DAY,
      end: NOW - 5 * DAY + 2 * HOUR,
      place: "4Seas",
      about: "",
      src: { from: "Social Layer", id: "warmup1", gid: "4seas" },
      image: "https://datastore.sola.day/cat-meme-flyer.webp",
    },
  });
  device.seed(CITY, {
    type: "ev/event",
    key: "sola-qtm-1",
    to: CITY,
    body: {
      title: "Crypto: A Spectrum of Views",
      start: NOW - 6 * HOUR,
      end: NOW - 4 * HOUR,
      place: "4Seas 1F",
      about: "",
      src: { from: "Social Layer", id: "qtm1", gid: "4seas", host: "Questions That Matter" },
      image: "https://datastore.sola.day/qtm-cover.webp",
    },
  });
  device.seed("did:zu:res", {
    type: "arc/item",
    key: "qtm-note-1",
    to: CITY,
    at: NOW - 4 * HOUR,
    body: {
      kind: "note",
      title: "QTM Session Notes",
      text: "Debate summary.",
      event: `${CITY}~sola-qtm-1`,
    },
  });

  const model = device.model<PlazaModel>("plaza");
  await device.settle();

  const snap1 = model.sources.plaza.getSnapshot();
  expect(snap1.events.find((e) => e.title === "Get ready for ETHChiangmai!")?.shown).toBe(false);
  const ethcm = snap1.events.find((e) => e.title === "ETHChiangmai 2026 Opening");
  expect(ethcm?.shown).toBe(true);
  expect(ethcm?.ruleId).toBe("ethchiangmai");
  expect(ethcm?.materials?.map((m) => [m.title, m.meta])).toEqual([
    ["Vitalik Buterin", "15:20"],
    ["ETHChiangmai 2026 Opening (full)", "3:54:07"],
  ]);
  expect(ethcm?.recordings).toBe(2);
  expect(ethcm?.materials?.map((m) => m.who)).toEqual(["Andy", "Andy"]);

  const qtm = snap1.events.find((e) => e.title === "Crypto: A Spectrum of Views");
  expect(qtm?.shown).toBe(true);
  expect(qtm?.ruleId).toBe("qtm");

  expect(
    (
      await model.commands.configure.run({
        rules: [
          { id: "qtm", label: "Questions That Matter", kind: "organizer", value: "Questions That Matter", on: true },
          { id: "ethchiangmai", label: "ETHChiangmai", kind: "topic", value: "ETHChiangmai", on: true },
        ],
      })
    ).ok,
  ).toBe(true);
  const snap2 = model.sources.plaza.getSnapshot();
  expect(snap2.events.filter((e) => e.shown).map((e) => e.title)).toEqual([
    "Crypto: A Spectrum of Views",
    "ETHChiangmai 2026 Opening",
    "开幕论坛",
  ]);

  expect(
    (
      await model.commands.configure.run({
        rules: [
          { id: "qtm", label: "Questions That Matter", kind: "organizer", value: "Questions That Matter", on: false },
          { id: "ethchiangmai", label: "ETHChiangmai", kind: "topic", value: "ETHChiangmai", on: true },
        ],
      })
    ).ok,
  ).toBe(true);
  expect(
    model.sources.plaza
      .getSnapshot()
      .events.filter((e) => e.shown)
      .some((e) => e.title === "Crypto: A Spectrum of Views"),
  ).toBe(false);
});

test("restores cross-author v02.cut event refs, folds arc/connect, ranks landscape scene photos ahead of portrait backdrops, and indexes co-occurring speakers", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();

  const oldEvRef = `did:v02:${OLD_HOST}~v02-eth26`;
  device.seed(CITY, {
    type: "ev/event",
    key: "v02-eth26",
    to: CITY,
    body: {
      title: "ETHChiangmai 2026 Opening",
      start: NOW - 6 * DAY,
      end: NOW - 6 * DAY + 3 * HOUR,
      place: "4Seas Nimman",
      about: "",
      v02: { id: "v02eth26", at: NOW - 6 * DAY, by: OLD_HOST, key: "v02-eth26", from: ["v02eth26"], listed: true },
    },
  });
  device.seed(CITY, {
    type: "v02/link",
    key: OLD_AUTHOR,
    to: CITY,
    at: NOW - 3 * DAY,
    body: { id: OLD_AUTHOR, did: "did:zu:res" },
  });

  device.seed(CITY, {
    type: "arc/file",
    key: "v02-backdrop",
    to: CITY,
    at: NOW - 6 * DAY + 1000,
    body: {
      kind: "image",
      title: "HW0t9hjacAAWbNJ",
      event: oldEvRef,
      file: { cid: "bafkreibackdrop", type: "image/jpeg", size: 2048 },
      w: 1071,
      h: 1200,
      v02: { id: "pic1", at: NOW - 6 * DAY + 1000, by: OLD_AUTHOR, key: "backdrop", from: ["pic1"] },
    },
  });
  device.seed("did:zu:res", {
    type: "arc/file",
    key: "backdrop",
    to: CITY,
    at: NOW - 6 * DAY + 1000,
    body: {
      kind: "image",
      title: "HW0t9hjacAAWbNJ",
      file: { cid: "bafkreibackdrop", type: "image/jpeg", size: 2048 },
      w: 1071,
      h: 1200,
      v02: { id: "pic1", at: NOW - 6 * DAY + 1000, by: OLD_AUTHOR, key: "backdrop", from: ["pic1"], cut: ["event"] },
    },
  });

  device.seed(CITY, {
    type: "arc/file",
    key: "v02-vitalik",
    to: CITY,
    at: NOW - 6 * DAY + 2000,
    body: {
      kind: "image",
      title: "HW1Fb5IaIAASU5_",
      event: oldEvRef,
      file: { cid: "bafkreivitalikstage", type: "image/jpeg", size: 4096 },
      w: 1200,
      h: 849,
      v02: { id: "pic2", at: NOW - 6 * DAY + 2000, by: OLD_AUTHOR, key: "vitalik", from: ["pic2"] },
    },
  });
  device.seed("did:zu:res", {
    type: "arc/file",
    key: "vitalik",
    to: CITY,
    at: NOW - 6 * DAY + 2000,
    body: {
      kind: "image",
      title: "HW1Fb5IaIAASU5_",
      file: { cid: "bafkreivitalikstage", type: "image/jpeg", size: 4096 },
      w: 1200,
      h: 849,
      v02: { id: "pic2", at: NOW - 6 * DAY + 2000, by: OLD_AUTHOR, key: "vitalik", from: ["pic2"], cut: ["event"] },
    },
  });

  device.seed("did:zu:res", {
    type: "arc/file",
    key: "cube",
    to: CITY,
    at: NOW - 6 * DAY + 3000,
    body: {
      kind: "image",
      title: "photo_2026-11-11 17.24.08",
      file: { cid: "bafkreicubelaunch", type: "image/jpeg", size: 4096 },
      w: 1200,
      h: 761,
    },
  });
  device.seed("did:zu:host", {
    type: "arc/connect",
    key: "did:zu:res~cube",
    to: CITY,
    at: NOW - 6 * DAY + 4000,
    body: { chan: oldEvRef, to: "did:zu:res~cube" },
  });

  device.seed(CITY, {
    type: "arc/item",
    key: "v02-post",
    to: CITY,
    at: NOW - 6 * DAY + 5000,
    body: {
      kind: "note",
      title: "Vitalik Buterin speaking at the launch of the Nimman Innovation Sandbox",
      text: "With depa and NIA.",
      event: oldEvRef,
      v02: { id: "post1", at: NOW - 6 * DAY + 5000, by: OLD_AUTHOR, key: "post1", from: ["post1"] },
    },
  });
  device.seed("did:zu:res", {
    type: "arc/item",
    key: "post1",
    to: CITY,
    at: NOW - 6 * DAY + 5000,
    body: {
      kind: "note",
      title: "Vitalik Buterin speaking at the launch of the Nimman Innovation Sandbox",
      text: "With depa and NIA.",
      v02: { id: "post1", at: NOW - 6 * DAY + 5000, by: OLD_AUTHOR, key: "post1", from: ["post1"], cut: ["event"] },
    },
  });

  device.online(true);
  await device.settle();

  const ethcm = model.sources.plaza.getSnapshot().events.find((e) => e.title === "ETHChiangmai 2026 Opening");
  expect(ethcm?.realPhotos).toBe(3);
  expect(ethcm?.photos.map((p) => p.cid)).toEqual(["bafkreivitalikstage", "bafkreicubelaunch", "bafkreibackdrop"]);
  expect(ethcm?.searchText).toContain("Vitalik Buterin");
  expect(ethcm?.searchText).not.toContain("HW1Fb5IaIAASU5_");

  device.seed("did:zu:host", event("ETHChiangmai 2025", NOW - 12 * DAY));
  device.seed("did:zu:res", {
    type: "arc/file",
    key: "transcript-pdf",
    to: CITY,
    at: NOW - 11 * DAY,
    body: {
      kind: "file",
      title: "PIT - Transcript",
      event: "did:zu:host~ETHChiangmai 2025",
      file: { cid: "bafkreipdfdoc", type: "application/pdf", size: 4096 },
      pages: 8,
      cover: { cid: "bafkreia4white", type: "image/webp", size: 512, w: 453, h: 640 },
    },
  });
  device.online(true);
  await device.settle();
  const eth25 = model.sources.plaza.getSnapshot().events.find((e) => e.title === "ETHChiangmai 2025");
  expect(eth25?.photos).toEqual([]);
  expect(eth25?.materials?.[0]?.title).toBe("PIT - Transcript");

  device.seed("did:zu:host", event("P1", NOW - 2 * DAY));
  device.seed("did:zu:host", event("P2", NOW - 3 * DAY));
  device.seed("did:zu:host", event("P3", NOW - 4 * DAY));
  device.seed("did:zu:host", event("P4", NOW - 5 * DAY));
  for (const k of ["P1", "P2", "P3", "P4"]) device.seed("did:zu:res", photo(`pic-${k}`, `did:zu:host~${k}`, `bafkrei${k}`));
  device.online(true);
  await device.settle();
  for (const k of ["P1", "P2", "P3", "P4"]) expect((await model.commands.pin.run({ id: `did:zu:host~${k}`, on: true })).ok).toBe(true);
  expect(
    model.sources.plaza
      .getSnapshot()
      .events.filter((e) => e.pinned)
      .map((e) => [e.title, e.pinOrder]),
  ).toEqual([
    ["P4", 1],
    ["P3", 2],
    ["P2", 3],
  ]);
});

test("an event a curator hid is listed as hidden even with nothing to show, so its host can be told why", async () => {
  const device = seeded();
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  expect(model.sources.plaza.getSnapshot().hidden).toEqual([]);

  expect((await model.commands.present.run({ id: "did:zu:host~下周的", on: false })).ok).toBe(true);
  await device.settle();
  const p = model.sources.plaza.getSnapshot();
  expect(p.coming.map((e) => e.title)).toEqual(["正在开"]);
  expect(p.hidden).toEqual([{ id: "did:zu:host~下周的", series: false }]);

  expect((await model.commands.present.run({ id: "did:zu:host~读书会", on: false, hideSeries: true })).ok).toBe(true);
  await device.settle();
  expect(model.sources.plaza.getSnapshot().hidden).toEqual([
    { id: "did:zu:host~下周的", series: false },
    { id: "did:zu:host~读书会", series: false },
  ]);
});

test("imported events in plaza fall back organizer to group name and resolve linked sola/account residents", async () => {
  const device = seeded();
  device.seed("did:zu:host", {
    type: "site/card",
    key: "card",
    to: CITY,
    body: { name: "搬运人", bio: "", links: [] },
  });
  device.seed("did:zu:res", {
    type: "site/card",
    key: "card",
    to: CITY,
    body: { name: "真正主理人", bio: "", links: [] },
  });
  device.seed("did:zu:host", {
    type: "ev/event",
    key: "sola-nameless",
    to: CITY,
    body: {
      title: "无名发起人活动",
      start: NOW + 2 * DAY,
      end: NOW + 2 * DAY + 2 * HOUR,
      place: "4Seas",
      about: "",
      src: { from: "Social Layer", id: "nameless1", gid: "4seas", group: "4Seas Group" },
    },
  });
  device.seed(CITY, {
    type: "ev/event",
    key: "sola-linked",
    to: CITY,
    body: {
      title: "已绑账号活动",
      start: NOW + 3 * DAY,
      end: NOW + 3 * DAY + 2 * HOUR,
      place: "4Seas",
      about: "",
      src: { from: "Social Layer", id: "linked1", gid: "4seas", group: "4Seas Group", host: "4Seas Group" },
      srcHosts: [{ id: "u77", name: "4Seas Group", image: "", url: "https://app.sola.day/profile/u77", own: true }],
    },
  });
  device.seed("did:zu:host", {
    type: "sola/auto",
    key: "4seas",
    to: CITY,
    body: { on: true, key: CITY, since: "2026-01-01" },
  });
  device.seed("did:zu:host", {
    type: "sola/account",
    key: "u77",
    to: CITY,
    body: { from: "Social Layer", who: "did:zu:res", on: true },
  });

  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  const snap = model.sources.plaza.getSnapshot();
  const nameless = snap.coming.find((e) => e.title === "无名发起人活动");
  const linked = snap.coming.find((e) => e.title === "已绑账号活动");
  expect(nameless?.organizer).toBe("4Seas Group");
  expect(nameless?.host).toBe("");
  expect(linked?.organizer).toBe("真正主理人");
  expect(linked?.host).toBe("did:zu:res");
});
