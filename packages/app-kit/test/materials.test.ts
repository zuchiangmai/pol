import { expect, test } from "vitest";
import {
  type AppContext,
  archiveMaterialsUnit,
  checkUnit,
  extractTapeQuotes,
  formatMaterialClock,
  materialDayKey,
  PAGE_SERVICES,
} from "../src/index.ts";
import { start } from "../src/testing.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 10, 24, 10, 0, 0);

const dummyApp = {
  name: "materials-probe",
  inject: { required: [...PAGE_SERVICES] } as const,
  grants: {},
  apply(_ctx: AppContext<(typeof PAGE_SERVICES)[number]>) {},
};

test("archiveMaterialsUnit is order-invariant, inherits event tags and dates, and isolates own private archive items", async () => {
  const device = start(dummyApp, {
    me: ADA,
    residents: [HOST, ADA, BOB, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const evStart = Date.UTC(2026, 10, 22, 11, 0, 0);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-salon",
    to: CITY,
    at: NOW - 90_000,
    body: {
      title: "清迈共居治理夜谈",
      start: evStart,
      end: evStart + 7_200_000,
      tz: "Asia/Bangkok",
      place: "院子",
      about: "探讨公共记忆与协议设计",
      tags: ["共居", "治理"],
    },
  });
  device.seed(COORD, {
    type: "ev/review",
    key: `${HOST}~ev-salon`,
    to: CITY,
    at: NOW - 85_000,
    body: { ok: true },
  });

  device.seed(BOB, {
    type: "arc/item",
    key: "note-1",
    to: CITY,
    at: NOW - 60_000,
    body: {
      kind: "note",
      title: "夜谈速记",
      text: "公共记忆归城邦，私人草稿归自己。",
      event: `${HOST}~ev-salon`,
      tags: ["圆桌"],
    },
  });

  device.seed(BOB, {
    type: "arc/file",
    key: "pic-loose",
    to: CITY,
    at: NOW - 50_000,
    body: {
      kind: "image",
      title: "院子灯火",
      file: { cid: "bafy-yard-pic", type: "image/jpeg", size: 4096 },
    },
  });
  device.seed(BOB, {
    type: "arc/connect",
    key: "conn-1",
    to: CITY,
    at: NOW - 48_000,
    body: {
      chan: `${HOST}~ev-salon`,
      to: `${BOB}~pic-loose`,
    },
  });

  device.seed(BOB, {
    type: "arc/file",
    key: "vid-clip",
    to: CITY,
    at: NOW - 45_000,
    body: {
      kind: "video",
      title: "开场花絮",
      file: { cid: "bafy-vid-mp4", type: "video/mp4", size: 16_000_000, name: "clip.mp4" },
      w: 1920,
      h: 1080,
      dur: 35_000,
      cover: { cid: "bafy-vid-cover", type: "image/webp", size: 12_000, w: 640, h: 360 },
      event: `${HOST}~ev-salon`,
    },
  });

  device.seed(ADA, {
    type: "tape/take",
    key: "take-1",
    to: CITY,
    at: NOW - 40_000,
    body: {
      title: "治理夜谈全场录音",
      event: `${HOST}~ev-salon`,
      start: evStart,
      parts: [{ n: 0, file: "bafy-audio-0", size: 8192, t0: 0, dur: 185_000, mime: "audio/webm", lv: "357864" }],
      marks: [{ at: 62_000, text: "身份可迁移" }],
      speakers: [{ sp: "S1", name: "阿泽" }],
      text: { file: "bafy-tr-1", size: 512 },
    },
  });

  device.seed(ADA, {
    type: "arc/item",
    key: "priv-note",
    to: CITY,
    at: NOW - 30_000,
    body: {
      kind: "note",
      title: "我的未公开随笔",
      text: "仅自己可见的档案馆不公开素材",
      event: `${HOST}~ev-salon`,
      private: true,
    },
  });

  device.seed(BOB, {
    type: "arc/item",
    key: "bob-secret",
    to: CITY,
    at: NOW - 25_000,
    body: {
      kind: "note",
      title: "别人的私密手记",
      text: "不应对外泄露",
      private: true,
    },
  });

  device.seed(ADA, {
    type: "pod/show",
    key: "podcast",
    to: CITY,
    at: NOW - 10_000,
    body: { title: "无关播客记录", about: "不应混入档案馆素材列表" },
  });

  await device.settle();

  const all = await device.ctx.store.query({ to: CITY });
  const relevant = all.filter((r) => r.header.type !== "pod/show");
  const unrelated = all.filter((r) => r.header.type === "pod/show");
  const unit = archiveMaterialsUnit(CITY);

  checkUnit(unit, relevant, unrelated);

  let state = unit.init();
  for (const rec of all) state = unit.apply(state, rec);
  const resolved = unit.view(state).resolve(device.ctx.city.now());

  expect(resolved.channels.find((c) => c.id === `${HOST}~ev-salon`)?.tags).toEqual(["共居", "治理"]);
  expect(resolved.archiveMaterials.map((m) => m.title)).toEqual(["治理夜谈全场录音", "开场花絮", "院子灯火", "夜谈速记"]);

  const clip = resolved.archiveMaterials.find((m) => m.title === "开场花絮");
  expect(clip).toMatchObject({
    kind: "video",
    cid: "bafy-vid-mp4",
    mime: "video/mp4",
    posterCid: "bafy-vid-cover",
    posterMime: "image/webp",
    fileCid: "bafy-vid-mp4",
    fileMime: "video/mp4",
    size: 16_000_000,
    eventRef: `${HOST}~ev-salon`,
    tags: ["共居", "治理"],
  });

  const note = resolved.archiveMaterials.find((m) => m.title === "夜谈速记");
  expect(note?.tags).toEqual(["共居", "治理", "圆桌"]);
  expect(note?.eventStart).toBe(evStart);
  expect(materialDayKey(note?.eventStart ?? 0, note?.eventTz)).toBe("2026-11-22");

  const connectedPic = resolved.archiveMaterials.find((m) => m.title === "院子灯火");
  expect(connectedPic?.tags).toEqual(["共居", "治理"]);
  expect(connectedPic?.eventRef).toBe(`${HOST}~ev-salon`);

  expect(resolved.ownPrivateMaterials.map((m) => m.title)).toEqual(["我的未公开随笔"]);
  expect(resolved.ownPrivateMaterials[0]?.tags).toEqual(["共居", "治理"]);
  expect(resolved.ownPrivateMaterials.some((m) => m.title === "别人的私密手记")).toBe(false);
  expect(resolved.archiveMaterials.some((m) => m.title === "无关播客记录")).toBe(false);

  const take = resolved.takesByItemId.get(`arc:${ADA}~take-1`);
  expect(take).toBeDefined();
  if (!take) throw new Error("missing take");
  const quotes = extractTapeQuotes(take, {
    segs: [
      { t: 60_000, d: 4000, sp: "S1", text: "身份和公共记忆都可以完整带走" },
      { t: 95_000, d: 3500, sp: "S1", text: "第二句足够长的现场讨论内容摘录" },
    ],
  });
  expect(formatMaterialClock(60_000)).toBe("01:00");
  expect(quotes[0]).toMatchObject({
    timeLabel: "01:00",
    speaker: "阿泽",
    text: "身份和公共记忆都可以完整带走（身份可迁移）",
    marked: true,
  });

  device.seed(BOB, {
    type: "tape/take",
    key: "untitled-take",
    to: CITY,
    at: NOW - 5_000,
    body: {
      event: `${HOST}~ev-salon`,
      title: "场边对谈",
      start: evStart,
      parts: [{ n: 0, file: "bafy-untitled-audio", size: 4096, t0: 0, dur: 125_000, mime: "audio/webm", lv: "1234" }],
    },
  });
  await device.settle();
  const allWithUntitled = await device.ctx.store.query({ to: CITY });
  let s2 = unit.init();
  for (const rec of allWithUntitled) s2 = unit.apply(s2, rec);
  const resolved2 = unit.view(s2).resolve(device.ctx.city.now());
  const audioNoQuotes = resolved2.archiveMaterials.find((m) => m.id === `arc:${BOB}~untitled-take`);
  expect(audioNoQuotes).toMatchObject({
    kind: "audio",
    title: "场边对谈",
    excerpt: "",
    tapeDurationMs: 125_000,
  });
});

test("archiveMaterialsUnit folds standalone host-signed live/report items onto their event and ignores spoofed non-host reports", async () => {
  const device = start(dummyApp, {
    me: ADA,
    residents: [HOST, ADA, BOB, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const evStart = Date.UTC(2026, 10, 22, 11, 0, 0);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-live",
    to: CITY,
    at: NOW - 90_000,
    body: {
      title: "周三社区夜话",
      start: evStart,
      end: evStart + 5_400_000,
      tz: "Asia/Bangkok",
      place: "客厅",
      about: "",
      tags: ["自治"],
    },
  });
  device.seed(COORD, {
    type: "ev/review",
    key: `${HOST}~ev-live`,
    to: CITY,
    at: NOW - 85_000,
    body: { ok: true },
  });

  device.seed(HOST, {
    type: "live/report",
    key: `${HOST}~ev-live`,
    to: CITY,
    at: NOW - 20_000,
    body: {
      event: `${HOST}~ev-live`,
      title: "现场讨论",
      about: "28 人围绕空间续租达成周三共学共识。",
      archivedAt: NOW - 20_000,
      people: 28,
      says: 42,
      agree: "先把周三固定共学跑起来。",
      views: [{ id: 1, slot: 0, name: "只留一楼", n: 15, say: "降低固定成本" }],
      pack: { file: "bafkreilivepack", size: 256 },
    },
  });

  device.seed(BOB, {
    type: "live/report",
    key: `${HOST}~ev-live`,
    to: CITY,
    at: NOW - 10_000,
    body: {
      event: `${HOST}~ev-live`,
      title: "伪造报告",
      archivedAt: NOW - 10_000,
      people: 1,
      says: 1,
      pack: { file: "bafkreifake", size: 64 },
    },
  });

  await device.settle();
  const all = await device.ctx.store.query({ to: CITY });
  const unit = archiveMaterialsUnit(CITY);
  checkUnit(unit, all, []);

  let state = unit.init();
  for (const rec of all) state = unit.apply(state, rec);
  const resolved = unit.view(state).resolve(device.ctx.city.now());

  expect(resolved.archiveMaterials.map((m) => m.title)).toEqual(["现场讨论"]);
  expect(resolved.archiveMaterials[0]).toMatchObject({
    kind: "text",
    eventRef: `${HOST}~ev-live`,
    tags: ["自治"],
    fileCid: "bafkreilivepack",
  });
  expect(resolved.archiveMaterials[0]?.fullText).toContain("先把周三固定共学跑起来。");
  expect(resolved.archiveMaterials[0]?.fullText).toContain("只留一楼（15 人）");
});
