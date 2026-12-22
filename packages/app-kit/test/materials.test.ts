import { Cid, RAW } from "@pol/zu";
import { expect, test } from "vitest";
import {
  type AppContext,
  archiveArticlesFromHeld,
  archiveCreatorKey,
  archiveMaterialsUnit,
  articleWorkGroupKey,
  articleWorkKind,
  buildDeckChapters,
  checkUnit,
  collectionEditKey,
  extractTapeQuotes,
  formatMaterialClock,
  isArticleMaterial,
  isCitySelfCredit,
  isDeckMaterial,
  isRecapMaterial,
  isReplayMaterial,
  materialDayKey,
  PAGE_SERVICES,
  readDeckArticle,
  recapBlockId,
  standIn,
  type Take,
  utf8,
  withoutCityCreators,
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

test("archiveMaterialsUnit folds arc/deck + arc/flip + arc/article + multi-channel event/topics order-invariantly and isolates private decks", async () => {
  const SHARER = "did:zu:sharer";
  const VISITOR = "did:zu:visitor";
  const device = start(dummyApp, {
    me: ADA,
    residents: [HOST, ADA, BOB, SHARER, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const evStart = Date.UTC(2026, 10, 23, 14, 0, 0);
  const evRef = `${HOST}~ev-deck-talk`;
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-deck-talk",
    to: CITY,
    at: NOW - 120_000,
    body: {
      title: "Information Finance Forum",
      start: evStart,
      end: evStart + 5_400_000,
      tz: "UTC",
      place: "Main Hall",
      about: "Shared epistemic infrastructure",
      tags: ["infofi", "protocol"],
    },
  });
  device.seed(COORD, {
    type: "ev/review",
    key: evRef,
    to: CITY,
    at: NOW - 115_000,
    body: { ok: true },
  });

  device.seed(COORD, {
    type: "arc/channel",
    key: "topic-research",
    to: CITY,
    at: NOW - 110_000,
    body: { title: "Research Library" },
  });
  device.seed(ADA, {
    type: "arc/channel",
    key: "topic-keynotes",
    to: CITY,
    at: NOW - 108_000,
    body: { title: "Keynote Decks" },
  });
  device.seed(BOB, {
    type: "arc/channel",
    key: "topic-removed",
    to: CITY,
    at: NOW - 106_000,
    body: { title: "Archived Drafts" },
  });

  const pubTakeRef = `${ADA}~take-keynote`;
  device.seed(ADA, {
    type: "tape/take",
    key: "take-keynote",
    to: CITY,
    at: NOW - 95_000,
    body: {
      event: evRef,
      title: "Keynote Recording",
      start: evStart,
      parts: [
        { n: 0, file: "bafy-deck-audio-0", size: 4096, t0: 0, dur: 90_000, mime: "audio/webm", lv: "2468" },
        { n: 1, file: "bafy-deck-audio-1", size: 4096, t0: 90_000, dur: 90_000, mime: "audio/webm", lv: "3579" },
      ],
      marks: [{ at: 45_000, text: "Markets aggregate local facts" }],
      text: { file: "bafy-deck-transcript", size: 1024 },
    },
  });

  const pubDeckRef = `${ADA}~deck-keynote`;
  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-keynote",
    to: CITY,
    at: NOW - 90_000,
    body: {
      title: "Initial Deck Title",
      pages: 4,
      files: [
        { cid: "bafy-slides-pdf", type: "application/pdf", size: 20_000, name: "infofi.pdf" },
        { cid: "bafy-slides-extra", type: "application/zip", size: 5_000, name: "assets.zip" },
      ],
      take: pubTakeRef,
      cover: { cid: "bafy-deck-cover", type: "image/webp", size: 8_192, w: 1280, h: 720 },
      event: evRef,
      about: "Initial summary",
      sharer: { by: SHARER },
    },
  });

  device.seed(ADA, {
    type: "arc/connect",
    key: "c-topic-1",
    to: CITY,
    at: NOW - 85_000,
    body: { chan: `${COORD}~topic-research`, to: pubDeckRef },
  });
  device.seed(ADA, {
    type: "arc/connect",
    key: "c-topic-2",
    to: CITY,
    at: NOW - 80_000,
    body: { chan: `${ADA}~topic-keynotes`, to: pubDeckRef },
  });
  device.seed(ADA, {
    type: "arc/connect",
    key: "c-topic-off-1",
    to: CITY,
    at: NOW - 79_000,
    body: { chan: `${BOB}~topic-removed`, to: pubDeckRef },
  });
  device.seed(ADA, {
    type: "arc/connect",
    key: "c-topic-off-2",
    to: CITY,
    at: NOW - 78_000,
    body: { chan: `${BOB}~topic-removed`, to: pubDeckRef, off: true },
  });

  device.seed(ADA, {
    type: "arc/edit",
    key: pubDeckRef,
    to: CITY,
    at: NOW - 75_000,
    body: { title: "From Event Markets to InfoFi", body: "Edited deck overview for community post." },
  });
  device.seed(BOB, {
    type: "arc/edit",
    key: pubDeckRef,
    to: CITY,
    at: NOW - 70_000,
    body: { title: "Unauthorized Spoof Title", body: "Unauthorized Spoof Body" },
  });

  device.seed(ADA, {
    type: "arc/flip",
    key: pubDeckRef,
    to: CITY,
    at: NOW - 68_000,
    body: {
      flips: [
        { t: 0, page: 1 },
        { t: 60_000, page: 2 },
      ],
      end: 180_000,
      src: "auto",
    },
  });
  device.seed(BOB, {
    type: "arc/flip",
    key: pubDeckRef,
    to: CITY,
    at: NOW - 65_000,
    body: {
      flips: [
        { t: 0, page: 4 },
        { t: 10_000, page: 3 },
      ],
      end: 180_000,
      src: "hand",
    },
  });
  device.seed(VISITOR, {
    type: "arc/flip",
    key: pubDeckRef,
    to: CITY,
    at: NOW - 64_000,
    body: {
      flips: [{ t: 0, page: 3 }],
      end: 180_000,
      src: "hand",
    },
  });
  device.seed(HOST, {
    type: "arc/flip",
    key: pubDeckRef,
    to: CITY,
    at: NOW - 60_000,
    body: {
      flips: [
        { t: 0, page: 1 },
        { t: 45_000, page: 2 },
        { t: 110_000, page: 3 },
      ],
      end: 180_000,
      src: "hand",
    },
  });

  device.seed(BOB, {
    type: "arc/article",
    key: "art-bob-orig",
    to: CITY,
    at: NOW - 58_000,
    body: { deck: pubDeckRef, lang: "", file: "bafy-art-orig-v1", size: 320 },
  });
  device.seed(BOB, {
    type: "arc/article",
    key: "art-bob-overwrite-attempt",
    to: CITY,
    at: NOW - 56_000,
    body: { deck: pubDeckRef, lang: "", file: "bafy-art-orig-spoof", size: 999 },
  });
  device.seed(VISITOR, {
    type: "arc/article",
    key: "art-visitor-fr",
    to: CITY,
    at: NOW - 55_000,
    body: { deck: pubDeckRef, lang: "fr", file: "bafy-art-fr-visitor", size: 200 },
  });
  device.seed(BOB, {
    type: "arc/article",
    key: "art-bob-zh",
    to: CITY,
    at: NOW - 54_000,
    body: { deck: pubDeckRef, lang: "zh", file: "bafy-art-zh-v1", size: 410 },
  });
  device.seed(COORD, {
    type: "arc/article",
    key: "art-coord-orig-v2",
    to: CITY,
    at: NOW - 50_000,
    body: { deck: pubDeckRef, lang: "", file: "bafy-art-orig-v2", size: 360 },
  });

  const privTakeRef = `${ADA}~take-priv`;
  device.seed(ADA, {
    type: "tape/take",
    key: "take-priv",
    to: CITY,
    at: NOW - 45_000,
    body: {
      event: evRef,
      title: "Private Rehearsal Audio",
      start: evStart,
      parts: [{ n: 0, file: "bafy-priv-audio", size: 2048, t0: 0, dur: 60_000, mime: "audio/webm", lv: "4455" }],
    },
  });
  const privDeckRef = `${ADA}~deck-priv`;
  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-priv",
    to: CITY,
    at: NOW - 44_000,
    body: {
      title: "Private Rehearsal Deck",
      pages: 2,
      files: [{ cid: "bafy-priv-pdf", type: "application/pdf", size: 4000, name: "rehearsal.pdf" }],
      take: privTakeRef,
      private: true,
    },
  });

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-mine",
    to: CITY,
    at: NOW - 43_000,
    body: {
      title: "Marked Mine Deck",
      pages: 3,
      files: [{ cid: "bafy-mine-pdf", type: "application/pdf", size: 3000 }],
    },
  });
  device.seed(ADA, {
    type: "arc/mark",
    key: `${ADA}~deck-mine`,
    to: CITY,
    at: NOW - 42_000,
    body: { to: "mine" },
  });

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-hidden",
    to: CITY,
    at: NOW - 41_000,
    body: {
      title: "Hidden Deck",
      pages: 2,
      files: [{ cid: "bafy-hide-pdf", type: "application/pdf", size: 2000 }],
    },
  });
  device.seed(ADA, {
    type: "arc/mark",
    key: `${ADA}~deck-hidden`,
    to: CITY,
    at: NOW - 40_000,
    body: { to: "hide" },
  });

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-dropped",
    to: CITY,
    at: NOW - 39_000,
    body: {
      title: "Dropped Deck",
      pages: 2,
      files: [{ cid: "bafy-drop-pdf", type: "application/pdf", size: 2000 }],
      private: true,
    },
  });
  device.seed(ADA, {
    type: "arc/mark",
    key: `${ADA}~deck-dropped`,
    to: CITY,
    at: NOW - 38_000,
    body: { to: "drop" },
  });

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-opened",
    to: CITY,
    at: NOW - 37_000,
    body: {
      title: "Opened Private Deck",
      pages: 5,
      files: [{ cid: "bafy-opened-pdf", type: "application/pdf", size: 5000 }],
      private: true,
    },
  });
  device.seed(ADA, {
    type: "arc/mark",
    key: `${ADA}~deck-opened`,
    to: CITY,
    at: NOW - 36_000,
    body: { to: "open" },
  });

  device.seed(BOB, {
    type: "arc/deck",
    key: "bob-priv-deck",
    to: CITY,
    at: NOW - 35_000,
    body: {
      title: "Bob Private Deck",
      pages: 2,
      files: [{ cid: "bafy-bob-priv", type: "application/pdf", size: 1500 }],
      private: true,
    },
  });

  await device.settle();

  const all = await device.ctx.store.query({ to: CITY });
  const unit = archiveMaterialsUnit(CITY);
  const adaView = device.ctx.city.now();
  checkUnit(unit, all, []);
  checkUnit({ ...unit, view: (s) => unit.view(s).resolve(adaView) }, all, []);

  let forwardState = unit.init();
  for (const rec of all) forwardState = unit.apply(forwardState, rec);
  let reverseState = unit.init();
  for (const rec of [...all].reverse()) reverseState = unit.apply(reverseState, rec);

  const resolved = unit.view(forwardState).resolve(adaView);
  const resolvedReverse = unit.view(reverseState).resolve(adaView);
  expect(resolvedReverse.archiveMaterials).toEqual(resolved.archiveMaterials);
  expect(resolvedReverse.ownPrivateMaterials).toEqual(resolved.ownPrivateMaterials);

  const deckItem = resolved.archiveMaterials.find((m) => m.id === `arc:${pubDeckRef}`);
  expect(deckItem).toBeDefined();
  if (!deckItem) throw new Error("expected public deck item");
  expect(isDeckMaterial(deckItem)).toBe(true);
  expect(isReplayMaterial(deckItem)).toBe(true);
  expect(deckItem.workKind).toBe("replay");
  expect(deckItem).toMatchObject({
    id: `arc:${pubDeckRef}`,
    ref: pubDeckRef,
    source: "archive",
    kind: "file",
    title: "From Event Markets to InfoFi",
    excerpt: "Edited deck overview for community post.",
    cid: "bafy-deck-cover",
    mime: "image/webp",
    posterCid: "bafy-deck-cover",
    posterMime: "image/webp",
    width: 1280,
    height: 720,
    fileCid: "bafy-slides-pdf",
    fileMime: "application/pdf",
    size: 25_000,
    durationMs: 180_000,
    tapeKey: "take-keynote",
    tapeDurationMs: 180_000,
    tapeTextCid: "bafy-deck-transcript",
    tapeWave: "24683579",
    authorDid: SHARER,
    channelRef: evRef,
    channelTitle: "Information Finance Forum",
    eventRef: evRef,
    eventTitle: "Information Finance Forum",
    eventStart: evStart,
    eventTz: "UTC",
    topicRefs: [`${ADA}~topic-keynotes`, `${COORD}~topic-research`],
    topicTitles: ["Keynote Decks", "Research Library"],
    tags: ["infofi", "protocol"],
  });
  expect(deckItem.inlineQuotes?.[0]?.text).toBe("Markets aggregate local facts");
  expect(deckItem.deck).toEqual({
    key: "deck-keynote",
    pages: 4,
    files: [
      { cid: "bafy-slides-pdf", type: "application/pdf", size: 20_000, name: "infofi.pdf" },
      { cid: "bafy-slides-extra", type: "application/zip", size: 5_000, name: "assets.zip" },
    ],
    takeRef: pubTakeRef,
    flips: [
      { t: 0, page: 1 },
      { t: 45_000, page: 2 },
      { t: 110_000, page: 3 },
    ],
    flipEnd: 180_000,
    articles: [
      { lang: "", cid: "bafy-art-orig-v2", size: 360, by: COORD, key: "art-coord-orig-v2", at: NOW - 50_000 },
      { lang: "zh-Hans", cid: "bafy-art-zh-v1", size: 410, by: BOB, key: "art-bob-zh", at: NOW - 54_000 },
    ],
    pairedRecapId: `arc:deck:${pubDeckRef}`,
  });
  const splitRecap = resolved.archiveMaterials.find((m) => m.id === `arc:deck:${pubDeckRef}`);
  expect(splitRecap).toBeDefined();
  expect(splitRecap && isRecapMaterial(splitRecap)).toBe(true);
  expect(splitRecap).toMatchObject({
    id: `arc:deck:${pubDeckRef}`,
    ref: `deck:${pubDeckRef}`,
    kind: "text",
    workKind: "recap",
    title: "From Event Markets to InfoFi",
    eventRef: evRef,
    article: {
      workKey: `deck:${pubDeckRef}`,
      kind: "recap",
      deckRef: pubDeckRef,
      deckKey: "deck-keynote",
      pages: 4,
      slides: { cid: "bafy-slides-pdf", type: "application/pdf", size: 20_000, name: "infofi.pdf" },
      cover: { cid: "bafy-deck-cover", type: "image/webp", size: 8_192 },
    },
  });
  expect(splitRecap?.topicRefs).toBeUndefined();
  expect(resolved.takesByItemId.get(`arc:${pubDeckRef}`)?.key).toBe("take-keynote");

  const nonDeck = resolved.archiveMaterials.find((m) => m.kind === "audio");
  expect(nonDeck && isDeckMaterial(nonDeck)).toBe(false);

  const pubTitles = resolved.archiveMaterials.map((m) => m.title);
  expect(pubTitles).toContain("Opened Private Deck");
  expect(pubTitles).not.toContain("Private Rehearsal Deck");
  expect(pubTitles).not.toContain("Marked Mine Deck");
  expect(pubTitles).not.toContain("Hidden Deck");
  expect(pubTitles).not.toContain("Dropped Deck");
  expect(pubTitles).not.toContain("Bob Private Deck");

  expect(resolved.ownPrivateMaterials.map((m) => m.title)).toEqual(["Marked Mine Deck", "Private Rehearsal Deck"]);
  expect(resolved.takesByItemId.get(`priv:${privDeckRef}`)?.key).toBe("take-priv");

  const signedOutResolved = unit.view(forwardState).resolve({ ...adaView, me: undefined, resident: false, roles: [] });
  expect(signedOutResolved.ownPrivateMaterials).toEqual([]);
  expect(signedOutResolved.takesByItemId.has(`priv:${privDeckRef}`)).toBe(false);

  const bobResolved = unit.view(forwardState).resolve({ ...adaView, me: BOB });
  expect(bobResolved.ownPrivateMaterials.map((m) => m.title)).toEqual(["Bob Private Deck"]);
  expect(bobResolved.takesByItemId.has(`priv:${privDeckRef}`)).toBe(false);
});

test("readDeckArticle and buildDeckChapters deterministically convert decks across all 4 fallback states", () => {
  expect(readDeckArticle(new Uint8Array([0xff, 0xfe]))).toBeUndefined();
  expect(readDeckArticle(utf8("{not-json"))).toBeUndefined();
  expect(readDeckArticle(utf8(JSON.stringify({ lang: "en", sections: [] })))).toBeUndefined();

  const articlePayload = utf8(
    JSON.stringify({
      lang: "en",
      sections: [
        {
          slide: 0,
          t: 0,
          paragraphs: [
            {
              t: 0,
              text: "  Prices carry local information, and community markets aggregate dispersed observations into shared knowledge.  ",
            },
          ],
        },
        {
          slide: 99,
          t: 45_000,
          paragraphs: [
            { t: 45_000, text: "Every slide stays anchored to its spoken reasoning." },
            { t: 58_000, text: "Offline archives let any resident verify the talk without a central server." },
          ],
        },
      ],
    }),
  );
  const parsedArticle = readDeckArticle(articlePayload);
  expect(parsedArticle).toBeDefined();
  expect(parsedArticle?.lang).toBe("en");
  expect(parsedArticle?.sections).toHaveLength(2);

  const sampleTake: Take = {
    cid: "bafy-sample-take",
    by: ADA,
    to: CITY,
    key: "take-1",
    at: NOW,
    pending: false,
    body: {
      event: `${HOST}~ev-1`,
      title: "InfoFi Keynote",
      start: NOW - 100_000,
      marks: [{ at: 47_000, text: "Core design invariant" }],
    },
  };

  const sampleTranscript = {
    segs: [
      { t: 0, d: 4000, sp: "1", text: "Prices carry local information across the city." },
      { t: 5000, d: 4500, sp: "1", text: "Community markets turn scattered clues into shared signals that help everyone coordinate." },
      { t: 10_000, d: 4500, sp: "1", text: "When residents stake reputation on clear outcomes, noise fades quickly." },
      { t: 46_000, d: 4000, sp: "1", text: "Every slide stays anchored to its spoken reasoning." },
      {
        t: 52_000,
        d: 5000,
        sp: "1",
        text: "Offline archives let any resident verify the talk without a central server or live connection.",
      },
      { t: 59_000, d: 5000, sp: "1", text: "Signed records travel directly across peer devices while keeping full provenance intact." },
    ],
  };

  const fromArticle = buildDeckChapters({
    title: "From Event Markets to InfoFi",
    pages: 3,
    ...(parsedArticle ? { article: parsedArticle } : {}),
    take: sampleTake,
    transcript: sampleTranscript,
    slideTexts: new Map([[3, "Offline Verification Architecture\n- Signed blobs\n- Zero server dependency"]]),
  });
  expect(fromArticle).toHaveLength(2);
  expect(fromArticle[0]).toMatchObject({
    index: 0,
    slide: 1,
    timeMs: 0,
    timeLabel: "00:00",
    heading: "Prices carry local information",
  });
  expect(fromArticle[1]).toMatchObject({
    index: 1,
    slide: 3,
    timeMs: 45_000,
    timeLabel: "00:45",
    heading: "Offline Verification Architecture",
    quote: "Every slide stays anchored to its spoken reasoning. (Core design invariant)",
  });

  const fromFlipsAndTranscript = buildDeckChapters({
    title: "From Event Markets to InfoFi",
    pages: 3,
    flips: [
      { t: 0, page: 1 },
      { t: 45_000, page: 2 },
    ],
    flipEnd: 90_000,
    take: sampleTake,
    transcript: sampleTranscript,
    slideTexts: new Map([[1, "Epistemic Markets"]]),
  });
  expect(fromFlipsAndTranscript).toHaveLength(2);
  expect(fromFlipsAndTranscript[0]?.slide).toBe(1);
  expect(fromFlipsAndTranscript[0]?.heading).toBe("Epistemic Markets");
  expect(fromFlipsAndTranscript[0]?.paragraphs[0]?.length).toBeGreaterThanOrEqual(120);
  expect(fromFlipsAndTranscript[0]?.paragraphs[0]?.length).toBeLessThanOrEqual(320);
  expect(fromFlipsAndTranscript[1]?.slide).toBe(2);
  expect(fromFlipsAndTranscript[1]?.timeLabel).toBe("00:45");
  expect(fromFlipsAndTranscript[1]?.quote).toContain("Core design invariant");

  const longSegs = Array.from({ length: 12 }, (_, i) => ({
    t: i * 10_000,
    d: 8000,
    sp: "1",
    text: `Segment ${i + 1} explains how local-first community archives preserve shared talks across devices.`,
  }));
  const fromTranscriptOnly = buildDeckChapters({
    title: "Unaligned Talk Deck",
    pages: 4,
    transcript: { segs: longSegs },
  });
  expect(fromTranscriptOnly).toHaveLength(3);
  expect(fromTranscriptOnly.map((c) => c.slide)).toEqual([1, 2, 3]);
  expect(fromTranscriptOnly.every((c) => c.paragraphs.length > 0)).toBe(true);

  const fromTakeMarksOnly = buildDeckChapters({
    title: "Marked Audio Deck",
    pages: 2,
    take: sampleTake,
  });
  expect(fromTakeMarksOnly).toHaveLength(1);
  expect(fromTakeMarksOnly[0]).toMatchObject({
    index: 0,
    slide: 1,
    timeMs: 47_000,
    timeLabel: "00:47",
    paragraphs: ["Core design invariant"],
    quote: "Core design invariant",
  });

  const fromSlideTextsOnly = buildDeckChapters({
    title: "Visual PDF Deck",
    pages: 3,
    slideTexts: new Map([
      [1, "Local-First Storage\nOPFS snapshots load in zero milliseconds offline."],
      [3, "Peer Replication\nSigned records converge in any arrival order."],
    ]),
  });
  expect(fromSlideTextsOnly).toEqual([
    {
      index: 0,
      slide: 1,
      timeMs: 0,
      timeLabel: "00:00",
      heading: "Local-First Storage",
      paragraphs: ["OPFS snapshots load in zero milliseconds offline."],
    },
    {
      index: 1,
      slide: 3,
      timeMs: 0,
      timeLabel: "00:00",
      heading: "Peer Replication",
      paragraphs: ["Signed records converge in any arrival order."],
    },
  ]);

  const fromFallbackMetadata = buildDeckChapters({
    title: "Standalone Architecture Slides",
    about: "Overview of decentralized city memory.",
    pages: 5,
  });
  expect(fromFallbackMetadata).toEqual([
    {
      index: 0,
      slide: 1,
      timeMs: 0,
      timeLabel: "00:00",
      heading: "Standalone Architecture Slides",
      paragraphs: ["Overview of decentralized city memory."],
    },
  ]);
});

test("archiveMaterialsUnit resolves settled did:seat sharer attribution and deck edit permissions", async () => {
  const seatDid = "did:seat:visa-mat-1";
  const settledSharer = "did:zu:settled-sharer";
  const device = start(dummyApp, {
    me: ADA,
    residents: [HOST, ADA, BOB, COORD, settledSharer],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  device.seed(COORD, {
    type: "arc/item",
    key: "seat-note",
    to: CITY,
    at: NOW - 30_000,
    body: { kind: "note", title: "Seated Note", text: "Body", sharer: { by: seatDid } },
  });
  device.seed(COORD, {
    type: "arc/file",
    key: "seat-file",
    to: CITY,
    at: NOW - 25_000,
    body: {
      kind: "image",
      title: "Seated Photo",
      file: { cid: "bafy-seat-img", type: "image/png", size: 2048 },
      sharer: { by: seatDid },
    },
  });
  device.seed(COORD, {
    type: "arc/deck",
    key: "seat-deck",
    to: CITY,
    at: NOW - 20_000,
    body: {
      title: "Seated Deck",
      pages: 2,
      files: [
        { cid: "bafy-slide-1", type: "image/png", size: 1024 },
        { cid: "bafy-slide-2", type: "image/png", size: 1024 },
      ],
      sharer: { by: seatDid },
    },
  });
  device.seed(settledSharer, {
    type: "arc/flip",
    key: `${COORD}~seat-deck`,
    to: CITY,
    at: NOW - 10_000,
    body: {
      flips: [
        { t: 0, page: 1 },
        { t: 4000, page: 2 },
      ],
      end: 9000,
    },
  });

  await device.settle();
  const all = await device.ctx.store.query({ to: CITY });
  const folded = checkUnit(archiveMaterialsUnit(CITY), all);
  const baseCity = device.ctx.city.now();
  const unsettled = folded.resolve(baseCity);
  expect(unsettled.archiveMaterials.find((m) => m.ref === `${COORD}~seat-note`)?.authorDid).toBe(seatDid);
  expect(unsettled.archiveMaterials.find((m) => m.ref === `${COORD}~seat-file`)?.authorDid).toBe(seatDid);
  const unsettledDeck = unsettled.archiveMaterials.find((m) => m.ref === `${COORD}~seat-deck`);
  expect(unsettledDeck?.authorDid).toBe(seatDid);
  expect(unsettledDeck?.deck?.flips).toBeUndefined();

  const settled = folded.resolve({ ...baseCity, seatDids: { [seatDid]: settledSharer } });
  expect(settled.archiveMaterials.find((m) => m.ref === `${COORD}~seat-note`)?.authorDid).toBe(settledSharer);
  expect(settled.archiveMaterials.find((m) => m.ref === `${COORD}~seat-file`)?.authorDid).toBe(settledSharer);
  const settledDeck = settled.archiveMaterials.find((m) => m.ref === `${COORD}~seat-deck`);
  expect(settledDeck?.authorDid).toBe(settledSharer);
  expect(settledDeck?.deck?.flips).toEqual([
    { t: 0, page: 1 },
    { t: 4000, page: 2 },
  ]);
  device.dispose();
});

test("archiveMaterialsUnit folds authorized tape/reel immediately while recording and after sealing, resolves space/item names, and respects curator arc/hide", async () => {
  const CURATOR = "did:zu:curator";
  const STRANGER = "did:zu:stranger";
  const device = start(dummyApp, {
    me: ADA,
    residents: [HOST, ADA, BOB, COORD, CURATOR],
    now: NOW,
  });
  device.office("coordinator", [COORD]);
  device.office("curator", [CURATOR]);

  device.seed(COORD, {
    type: "space/item",
    key: "main-hall",
    to: CITY,
    at: NOW - 80_000,
    body: {
      name: "Main Hall",
      rule: "open",
    },
  });

  device.seed(CURATOR, {
    type: "tape/reel",
    key: "reel-live-1",
    to: CITY,
    at: NOW - 40_000,
    body: {
      space: `${COORD}~main-hall`,
      start: NOW - 300_000,
      end: NOW - 120_000,
      state: "recording",
      mime: "audio/ogg",
      parts: [
        {
          n: 0,
          file: "bafkreireelpart0",
          size: 12_000,
          t0: 0,
          dur: 180_000,
          mime: "audio/ogg",
          lv: "2468",
        },
      ],
      spoken: ["en", "zh"],
      shown: ["en", "zh", "th"],
      terms: ["Zuzalu", "ZuTalk"],
    },
  });

  device.seed(ADA, {
    type: "tape/reel",
    key: "reel-unauthorized-resident",
    to: CITY,
    at: NOW - 35_000,
    body: {
      space: `${COORD}~main-hall`,
      spaceName: "Main Hall",
      start: NOW - 200_000,
      end: NOW - 100_000,
      state: "sealed",
      mime: "audio/ogg",
      parts: [],
    },
  });
  device.seed(STRANGER, {
    type: "tape/reel",
    key: "reel-unauthorized-stranger",
    to: CITY,
    at: NOW - 34_000,
    body: {
      space: `${COORD}~main-hall`,
      spaceName: "Main Hall",
      start: NOW - 200_000,
      end: NOW - 100_000,
      state: "sealed",
      mime: "audio/ogg",
      parts: [],
    },
  });

  await device.settle();
  const liveHeld = await device.ctx.store.query({ to: CITY });
  const liveFolded = checkUnit(archiveMaterialsUnit(CITY), liveHeld);
  const liveResolved = liveFolded.resolve(device.ctx.city.now());

  const reelRef = `${CURATOR}~reel-live-1`;
  const liveItem = liveResolved.archiveMaterials.find((m) => m.ref === reelRef);
  expect(liveItem).toBeDefined();
  expect(liveItem?.id).toBe(`arc:reel:${reelRef}`);
  expect(liveItem?.kind).toBe("audio");
  expect(liveItem?.title).toBe("Main Hall · Venue Recording");
  expect(liveItem?.reelState).toBe("recording");
  expect(liveItem?.spaceName).toBe("Main Hall");
  expect(liveItem?.tags).toEqual(["Venue", "Recording"]);
  expect(liveItem?.tapeDurationMs).toBe(180_000);
  expect(liveItem?.tapeWave).toBe("2468");
  expect(liveResolved.reelsByItemId.get(`arc:reel:${reelRef}`)?.body.terms).toEqual(["Zuzalu", "ZuTalk"]);
  expect(liveResolved.archiveMaterials.some((m) => m.ref.includes("unauthorized"))).toBe(false);

  device.seed(CURATOR, {
    type: "tape/reel",
    key: "reel-live-1",
    to: CITY,
    at: NOW - 20_000,
    body: {
      space: `${COORD}~main-hall`,
      spaceName: "Main Hall",
      start: NOW - 300_000,
      end: NOW - 60_000,
      state: "sealed",
      mime: "audio/ogg",
      parts: [
        {
          n: 0,
          file: "bafkreireelpart0",
          size: 12_000,
          t0: 0,
          dur: 180_000,
          mime: "audio/ogg",
          lv: "2468",
        },
        {
          n: 1,
          file: "bafkreireelpart1",
          size: 8_000,
          t0: 180_000,
          dur: 60_000,
          mime: "audio/ogg",
          lv: "57",
        },
      ],
    },
  });

  await device.settle();
  const sealedHeld = await device.ctx.store.query({ to: CITY });
  const sealedResolved = checkUnit(archiveMaterialsUnit(CITY), sealedHeld).resolve(device.ctx.city.now());
  const sealedItem = sealedResolved.archiveMaterials.find((m) => m.ref === reelRef);
  expect(sealedItem?.reelState).toBe("sealed");
  expect(sealedItem?.tapeDurationMs).toBe(240_000);
  expect(sealedItem?.size).toBe(20_000);

  device.seed(CURATOR, {
    type: "arc/hide",
    key: reelRef,
    to: CITY,
    at: NOW - 10_000,
    body: {},
  });
  await device.settle();
  const hiddenHeld = await device.ctx.store.query({ to: CITY });
  const hiddenResolved = checkUnit(archiveMaterialsUnit(CITY), hiddenHeld).resolve(device.ctx.city.now());
  expect(hiddenResolved.archiveMaterials.find((m) => m.ref === reelRef)).toBeUndefined();

  device.dispose();
});

test("a public creator catalogue respects event review through placement and keeps personal drafts only in the private picker", async () => {
  const visitor = "did:web:visitor.example";
  const event = `${HOST}~community`;
  const speaker = "did:web:speaker.example";
  const device = start(dummyApp, { me: ADA, residents: [HOST, ADA, BOB, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "community",
    to: CITY,
    at: NOW - 200,
    body: {
      title: "Talk",
      start: NOW,
      end: NOW + 3_600_000,
      tz: "UTC",
      place: "Hall",
      about: "",
      agenda: [{ at: NOW, title: "Presentation", who: "Speaker", by: speaker }],
    },
  });
  device.seed(COORD, { type: "ev/review", key: event, to: CITY, at: NOW - 199, body: { ok: true } });
  device.seed(visitor, { type: "ev/join", key: event, to: CITY, at: NOW - 180, body: {} });
  const note = (by: string, key: string, extra: object = {}) => {
    device.seed(by, { type: "arc/item", key, to: CITY, at: NOW - 160, body: { kind: "note", title: key, ...extra } });
    device.seed(by, { type: "arc/connect", key, to: CITY, at: NOW - 150, body: { chan: event, to: `${by}~${key}` } });
  };
  note(ADA, "draft", { private: true });
  note(ADA, "placed", { creator: [{ did: speaker }] });
  note(ADA, "hidden");
  note(BOB, "recording", { event });
  note(visitor, "submitted");
  note(visitor, "accepted");
  device.seed(HOST, { type: "arc/mark", key: `${ADA}~hidden`, to: CITY, at: NOW - 140, body: { to: "hide" } });
  device.seed(visitor, { type: "arc/mark", key: `${visitor}~submitted`, to: CITY, at: NOW - 120, body: { to: "open" } });
  device.seed(HOST, { type: "arc/mark", key: `${visitor}~accepted`, to: CITY, at: NOW - 100, body: { to: "open" } });
  await device.settle();
  const unit = archiveMaterialsUnit(CITY);
  const folded = checkUnit(unit, device.records());
  const view = device.ctx.city.now();
  expect(folded.resolve(view).ownPrivateMaterials.map((m) => m.title)).toEqual(["draft"]);
  const pub = folded.resolve(view, undefined, { publicOnly: true });
  expect(pub.ownPrivateMaterials).toEqual([]);
  expect(pub.archiveMaterials.map((m) => m.title).sort()).toEqual(["accepted", "placed", "recording"]);
  const placed = pub.archiveMaterials.find((m) => m.title === "placed");
  expect(placed?.eventRef).toBe(event);
  expect(placed?.sourceEvent).toBeUndefined();
  const recording = pub.archiveMaterials.find((m) => m.title === "recording");
  expect(recording?.sourceEvent).toBe(event);
  expect(recording?.creator).toBeUndefined();
  device.dispose();
});

test("a change of coordinator preserves placements, credits and authorized edits on the original city collection", async () => {
  const device = start(dummyApp, { me: BOB, residents: [HOST, ADA, BOB, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  device.terms([
    { role: "coordinator", who: HOST, from: NOW - 500, until: NOW - 200 },
    { role: "coordinator", who: COORD, from: NOW - 200 },
  ]);
  const chan = `${HOST}~shared`;
  const item = `${ADA}~source`;
  const credits = {
    contributor: [{ did: "did:web:editor.example" }],
    agent: [{ name: "Library Agent", roleName: "Curation", with: ["did:web:editor.example"] }],
  };
  device.seed(HOST, { type: "arc/channel", key: "shared", to: CITY, at: NOW - 410, body: { owner: CITY, title: "Reading", set: true } });
  device.seed(COORD, {
    type: "arc/edit",
    key: collectionEditKey(chan, "credits"),
    to: CITY,
    at: NOW - 110,
    body: { collection: { credits } },
  });
  device.seed(ADA, {
    type: "arc/edit",
    key: collectionEditKey(chan, "credits"),
    to: CITY,
    at: NOW - 70,
    body: { collection: { credits: {} } },
  });
  device.seed(ADA, { type: "arc/item", key: "source", to: CITY, at: NOW - 400, body: { title: "Source", kind: "note", text: "Notes" } });
  device.seed(HOST, { type: "arc/connect", key: "link", to: CITY, at: NOW - 390, body: { chan, to: item } });
  device.seed(COORD, {
    type: "arc/sharer",
    key: archiveCreatorKey(item),
    to: CITY,
    at: NOW - 110,
    body: { credits: { creator: [{ did: "did:web:writer.example" }] } },
  });
  device.seed(COORD, {
    type: "arc/edit",
    key: collectionEditKey(chan, "title"),
    to: CITY,
    at: NOW - 100,
    body: { collection: { title: "Library" } },
  });
  device.seed(HOST, {
    type: "arc/edit",
    key: collectionEditKey(chan, "title"),
    to: CITY,
    at: NOW - 50,
    body: { collection: { title: "Invalid" } },
  });
  device.seed(ADA, {
    type: "arc/edit",
    key: collectionEditKey(chan, "removed"),
    to: CITY,
    at: NOW - 10,
    body: { collection: { removed: true } },
  });
  await device.settle();
  const resolved = checkUnit(archiveMaterialsUnit(CITY), device.records()).resolve(device.ctx.city.now());
  expect(resolved.channels.find((c) => c.id === chan)?.title).toBe("Library");
  expect(resolved.channels.find((c) => c.id === chan)).toMatchObject(credits);
  expect(resolved.archiveMaterials[0]).not.toHaveProperty("agent");
  expect(resolved.archiveMaterials[0]).toMatchObject({
    title: "Source",
    creator: [{ did: "did:web:writer.example" }],
    topicTitles: ["Library"],
  });
  device.dispose();
});

test("preserves the author's edited body when a coordinator edits title or an unauthorized resident writes arc/edit", async () => {
  const STRANGER = "did:zu:stranger";
  const old = "a".repeat(64);
  const id = "b".repeat(64);
  const key = `v02-${id}`;
  const itemRef = `${ADA}~${key}`;
  const fullText = `Opening\n${"word ".repeat(4_500)}Final line`;
  const truncated = `${fullText.slice(0, 19_999)}…`;
  const device = start(dummyApp, { me: ADA, residents: [ADA, COORD, STRANGER], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(CITY, { type: "v02/link", key: old, to: CITY, at: NOW - 500, body: { id: old, did: ADA } });
  device.seed(CITY, {
    type: "arc/item",
    key,
    to: CITY,
    at: NOW - 400,
    body: { kind: "transcript", title: "Transcript · Session", text: fullText, v02: { id, by: old, at: 1, key } },
  });
  device.seed(ADA, {
    type: "arc/item",
    key,
    to: CITY,
    at: NOW - 300,
    body: { kind: "note", title: "Transcript · Session", text: truncated, v02: { id, at: 1, cut: ["body"] } },
  });
  device.seed(ADA, {
    type: "arc/edit",
    key: itemRef,
    to: CITY,
    at: NOW - 200,
    body: { body: "Author's concise summary" },
  });
  device.seed(COORD, {
    type: "arc/edit",
    key: itemRef,
    to: CITY,
    at: NOW - 100,
    body: { title: "Coordinator Renamed Title", body: "Ignored coordinator body" },
  });
  device.seed(STRANGER, {
    type: "arc/edit",
    key: itemRef,
    to: CITY,
    at: NOW - 50,
    body: { title: "Unauthorized Title", body: "Unauthorized body" },
  });
  await device.settle();

  const resolved = checkUnit(archiveMaterialsUnit(CITY), device.records()).resolve(device.ctx.city.now());
  const item = resolved.archiveMaterials.find((m) => m.ref === itemRef);
  expect(item).toMatchObject({
    title: "Coordinator Renamed Title",
    fullText: "Author's concise summary",
  });
  device.dispose();
});

test("preserves an author's arc/edit keyed by a pre-link V0.2 stand-in ref", async () => {
  const old = "c".repeat(64);
  const id = "d".repeat(64);
  const key = `v02-${id}`;
  const itemRef = `${ADA}~${key}`;
  const standInRef = `${standIn(old)}~${key}`;
  const fullText = `Opening\n${"word ".repeat(4_500)}Final line`;
  const truncated = `${fullText.slice(0, 19_999)}…`;
  const device = start(dummyApp, { me: ADA, residents: [ADA], now: NOW });
  device.seed(CITY, { type: "v02/link", key: old, to: CITY, at: NOW - 500, body: { id: old, did: ADA } });
  device.seed(CITY, {
    type: "arc/item",
    key,
    to: CITY,
    at: NOW - 400,
    body: { kind: "transcript", title: "Transcript · Stand-In", text: fullText, v02: { id, by: old, at: 1, key } },
  });
  device.seed(ADA, {
    type: "arc/item",
    key,
    to: CITY,
    at: NOW - 300,
    body: { kind: "note", title: "Transcript · Stand-In", text: truncated, v02: { id, at: 1, cut: ["body"] } },
  });
  device.seed(ADA, {
    type: "arc/edit",
    key: standInRef,
    to: CITY,
    at: NOW - 200,
    body: { body: "Edited before stand-in ref rewrite" },
  });
  await device.settle();

  const resolved = checkUnit(archiveMaterialsUnit(CITY), device.records()).resolve(device.ctx.city.now());
  const item = resolved.archiveMaterials.find((m) => m.ref === itemRef);
  expect(item?.fullText).toBe("Edited before stand-in ref rewrite");
  device.dispose();
});

test("folds authorized arc/edit cover pic onto coverless public videos while respecting private items and newer author records", async () => {
  const STRANGER = "did:zu:stranger";
  const pubRef = `${ADA}~vid-pub`;
  const privRef = `${ADA}~vid-priv`;
  const device = start(dummyApp, { me: ADA, residents: [ADA, COORD, STRANGER], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(ADA, {
    type: "arc/file",
    key: "vid-pub",
    to: CITY,
    at: NOW - 400,
    body: {
      kind: "video",
      title: "Coverless Stage Clip",
      file: { cid: "bafkreividpub", type: "video/quicktime", size: 16_841_478, name: "IMG_1133.MOV" },
    },
  });
  device.seed(ADA, {
    type: "arc/file",
    key: "vid-priv",
    to: CITY,
    at: NOW - 400,
    body: {
      kind: "video",
      title: "Private Stage Clip",
      private: true,
      file: { cid: "bafkreividpriv", type: "video/quicktime", size: 4_000_000, name: "priv.mov" },
    },
  });
  device.seed(STRANGER, {
    type: "arc/edit",
    key: pubRef,
    to: CITY,
    at: NOW - 300,
    body: { pic: { cid: "bafkreistranger", type: "image/jpeg", size: 5000, w: 640, h: 360 } },
  });
  device.seed(COORD, {
    type: "arc/edit",
    key: pubRef,
    to: CITY,
    at: NOW - 200,
    body: { pic: { cid: "bafkreicoordcover", type: "image/jpeg", size: 72_000, w: 960, h: 540 } },
  });
  device.seed(COORD, {
    type: "arc/edit",
    key: privRef,
    to: CITY,
    at: NOW - 200,
    body: { pic: { cid: "bafkreicoordpriv", type: "image/jpeg", size: 12_000, w: 640, h: 360 } },
  });
  await device.settle();

  const unit = archiveMaterialsUnit(CITY);
  const resolved1 = checkUnit(unit, device.records()).resolve(device.ctx.city.now());
  const pub1 = resolved1.archiveMaterials.find((m) => m.ref === pubRef);
  expect(pub1).toMatchObject({
    posterCid: "bafkreicoordcover",
    posterMime: "image/jpeg",
    width: 960,
    height: 540,
  });
  const priv1 = resolved1.ownPrivateMaterials.find((m) => m.ref === privRef);
  expect(priv1?.posterCid).toBeUndefined();

  device.seed(ADA, {
    type: "arc/file",
    key: "vid-pub",
    to: CITY,
    at: NOW - 100,
    body: {
      kind: "video",
      title: "Coverless Stage Clip",
      file: { cid: "bafkreividpub", type: "video/quicktime", size: 16_841_478, name: "IMG_1133.MOV" },
      cover: { cid: "bafkreiauthornewer", type: "image/webp", size: 42_000, w: 640, h: 360 },
      w: 1920,
      h: 1080,
    },
  });
  await device.settle();

  const resolved2 = checkUnit(unit, device.records()).resolve(device.ctx.city.now());
  const pub2 = resolved2.archiveMaterials.find((m) => m.ref === pubRef);
  expect(pub2).toMatchObject({
    posterCid: "bafkreiauthornewer",
    posterMime: "image/webp",
    width: 1920,
    height: 1080,
  });
  device.dispose();
});

test("decouples standalone Recaps and Articles, inherits Speaker/Editor credits, groups multi-lang editions, and enforces Marks", async () => {
  const SPEAKER = "did:web:speaker.example";
  const EDITOR = "did:web:editor.example";
  const AUTHOR = "did:web:author.example";
  const STRANGER = "did:web:stranger.example";
  const device = start(dummyApp, {
    me: AUTHOR,
    residents: [HOST, SPEAKER, EDITOR, AUTHOR, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const evRef = `${HOST}~sleep-panel`;
  device.seed(HOST, {
    type: "ev/event",
    key: "sleep-panel",
    to: CITY,
    at: NOW - 100_000,
    body: {
      title: "Sleep Environment Roundtable",
      start: NOW - 3_600_000,
      end: NOW,
      tz: "UTC",
      place: "Garden",
      about: "Slide-less audio discussion",
      agenda: [{ at: NOW - 3_600_000, title: "Opening", who: "Dr. Sid", by: SPEAKER }],
    },
  });
  device.seed(COORD, { type: "ev/review", key: evRef, to: CITY, at: NOW - 99_000, body: { ok: true } });

  device.seed(HOST, {
    type: "arc/file",
    key: "panel-photo",
    to: CITY,
    at: NOW - 95_000,
    body: {
      kind: "image",
      title: "Roundtable Photo",
      event: evRef,
      file: { cid: "bafy-panel-photo", type: "image/jpeg", size: 64_000, name: "panel.jpg" },
      w: 1600,
      h: 1067,
    },
  });

  device.seed(EDITOR, {
    type: "tape/take",
    key: "panel-take",
    to: CITY,
    at: NOW - 92_000,
    body: {
      event: evRef,
      title: "Roundtable Audio",
      start: NOW - 3_600_000,
      parts: [{ n: 0, file: "bafy-panel-audio", size: 8192, t0: 0, dur: 1_800_000, mime: "audio/webm", lv: "4567" }],
    },
  });

  device.seed(EDITOR, {
    type: "arc/article",
    key: "recap-sleep-en",
    to: CITY,
    at: NOW - 80_000,
    body: {
      kind: "recap",
      work: "recap-sleep-roundtable",
      title: "Why Cool Rooms Deepen Slow-Wave Sleep",
      about: "Core thermal mechanisms from the evening roundtable.",
      event: evRef,
      from: [`${EDITOR}~panel-take`, `${HOST}~panel-photo`],
      lang: "en",
      file: "bafy-recap-sleep-en",
      size: 2048,
      creator: [{ did: EDITOR, name: "Editorial Desk", roleName: "Compiler" }],
    },
  });
  device.seed(COORD, {
    type: "arc/article",
    key: "recap-sleep-zh",
    to: CITY,
    at: NOW - 78_000,
    body: {
      kind: "recap",
      work: "recap-sleep-roundtable",
      event: evRef,
      lang: "zh",
      file: "bafy-recap-sleep-zh",
      size: 2240,
      creator: [{ did: EDITOR, name: "Editorial Desk", roleName: "Compiler" }],
    },
  });
  device.seed(STRANGER, {
    type: "arc/article",
    key: "recap-sleep-hijack",
    to: CITY,
    at: NOW - 77_000,
    body: {
      kind: "recap",
      work: "recap-sleep-roundtable",
      lang: "fr",
      file: "bafy-hijack",
      size: 100,
    },
  });
  device.seed(STRANGER, {
    type: "arc/mark",
    key: "work:recap-sleep-roundtable",
    to: CITY,
    at: NOW - 76_000,
    body: { to: "hide" },
  });

  device.seed(AUTHOR, {
    type: "arc/article",
    key: "civic-epistemology:en",
    to: CITY,
    at: NOW - 70_000,
    body: {
      kind: "article",
      title: "Civic Epistemology in Shared Cities",
      about: "An independent essay on public verification.",
      lang: "en",
      file: "bafy-essay-en",
      size: 1500,
    },
  });
  device.seed(AUTHOR, {
    type: "arc/article",
    key: "civic-epistemology:zh-Hans",
    to: CITY,
    at: NOW - 68_000,
    body: {
      kind: "article",
      lang: "zh-Hans",
      file: "bafy-essay-zh",
      size: 1620,
    },
  });

  device.seed(AUTHOR, {
    type: "arc/article",
    key: "hidden-essay",
    to: CITY,
    at: NOW - 60_000,
    body: {
      kind: "article",
      title: "Hidden Essay",
      lang: "en",
      file: "bafy-hidden-essay",
      size: 900,
    },
  });
  device.seed(AUTHOR, {
    type: "arc/mark",
    key: `${AUTHOR}~hidden-essay`,
    to: CITY,
    at: NOW - 59_000,
    body: { to: "hide" },
  });

  device.seed(AUTHOR, {
    type: "arc/article",
    key: "mine-essay",
    to: CITY,
    at: NOW - 58_000,
    body: {
      kind: "article",
      title: "Personal Draft Article",
      lang: "en",
      file: "bafy-mine-essay",
      size: 880,
    },
  });
  device.seed(AUTHOR, {
    type: "arc/mark",
    key: `article:${AUTHOR}~mine-essay`,
    to: CITY,
    at: NOW - 57_000,
    body: { to: "mine" },
  });

  device.seed(AUTHOR, {
    type: "arc/article",
    key: "dropped-essay",
    to: CITY,
    at: NOW - 56_000,
    body: {
      kind: "article",
      title: "Dropped Draft Article",
      private: true,
      lang: "en",
      file: "bafy-dropped-essay",
      size: 500,
    },
  });
  device.seed(AUTHOR, {
    type: "arc/mark",
    key: `${AUTHOR}~dropped-essay`,
    to: CITY,
    at: NOW - 55_000,
    body: { to: "drop" },
  });

  device.seed(EDITOR, {
    type: "arc/item",
    key: "legacy-minutes",
    to: CITY,
    at: NOW - 50_000,
    body: {
      kind: "text",
      title: "Roundtable Quick Summary",
      text: "Key takeaways from the evening session.",
      event: evRef,
      from: [`${EDITOR}~panel-take`],
    },
  });

  await device.settle();

  expect(articleWorkKind({ deck: "a~b" })).toBe("recap");
  expect(articleWorkKind({ event: evRef })).toBe("recap");
  expect(articleWorkKind({})).toBe("article");
  expect(articleWorkKind({ kind: "article", event: evRef })).toBe("article");

  const visibleArts = archiveArticlesFromHeld(device.records(), device.ctx.city.now());
  expect(visibleArts.map((a) => a.key).sort()).toEqual([
    "civic-epistemology:en",
    "civic-epistemology:zh-Hans",
    "recap-sleep-en",
    "recap-sleep-hijack",
    "recap-sleep-zh",
  ]);
  const enEssayItem = visibleArts.find((a) => a.key === "civic-epistemology:en");
  const zhEssayItem = visibleArts.find((a) => a.key === "civic-epistemology:zh-Hans");
  expect(enEssayItem && articleWorkGroupKey(enEssayItem)).toBe(`article:${AUTHOR}~civic-epistemology`);
  expect(zhEssayItem && articleWorkGroupKey(zhEssayItem)).toBe(`article:${AUTHOR}~civic-epistemology`);

  const unit = archiveMaterialsUnit(CITY);
  const folded = checkUnit(unit, device.records());
  const resolved = folded.resolve(device.ctx.city.now(), undefined, { publicOnly: true });

  const slideLessRecap = resolved.archiveMaterials.find((m) => m.id === "arc:work:recap-sleep-roundtable");
  expect(slideLessRecap).toBeDefined();
  expect(slideLessRecap && isRecapMaterial(slideLessRecap)).toBe(true);
  expect(slideLessRecap && isDeckMaterial(slideLessRecap)).toBe(false);
  expect(slideLessRecap).toMatchObject({
    ref: "work:recap-sleep-roundtable",
    workKind: "recap",
    kind: "text",
    title: "Why Cool Rooms Deepen Slow-Wave Sleep",
    excerpt: "Core thermal mechanisms from the evening roundtable.",
    eventRef: evRef,
    sourceEvent: evRef,
    creator: [
      { did: SPEAKER, name: "Dr. Sid", roleName: "Speaker" },
      { did: EDITOR, name: "Editorial Desk", roleName: "Editor" },
    ],
    article: {
      workKey: "work:recap-sleep-roundtable",
      kind: "recap",
      pages: 0,
      from: [`${EDITOR}~panel-take`, `${HOST}~panel-photo`],
    },
  });
  expect(slideLessRecap?.article?.slides).toBeUndefined();
  expect(slideLessRecap?.article?.articles.map((a) => a.lang)).toEqual(["en", "zh-Hans"]);

  const standaloneEssay = resolved.archiveMaterials.find((m) => m.id === `arc:article:${AUTHOR}~civic-epistemology`);
  expect(standaloneEssay).toBeDefined();
  expect(standaloneEssay && isArticleMaterial(standaloneEssay)).toBe(true);
  expect(standaloneEssay).toMatchObject({
    ref: `article:${AUTHOR}~civic-epistemology`,
    workKind: "article",
    kind: "text",
    title: "Civic Epistemology in Shared Cities",
    creator: [{ did: AUTHOR, roleName: "Author" }],
    article: {
      workKey: `article:${AUTHOR}~civic-epistemology`,
      kind: "article",
      pages: 0,
    },
  });
  expect(standaloneEssay?.article?.articles.map((a) => a.lang)).toEqual(["en", "zh-Hans"]);

  const photoItem = resolved.archiveMaterials.find((m) => m.ref === `${HOST}~panel-photo`);
  expect(photoItem?.workKind).toBe("photo");
  expect(photoItem?.manuscriptPhotoId).toBe(recapBlockId(`${HOST}~panel-photo`));

  const legacyMinutes = resolved.archiveMaterials.find((m) => m.ref === `${EDITOR}~legacy-minutes`);
  expect(legacyMinutes?.workKind).toBe("recap");

  expect(resolved.archiveMaterials.some((m) => m.title === "Hidden Essay")).toBe(false);
  expect(resolved.archiveMaterials.some((m) => m.title === "Personal Draft Article")).toBe(false);
  expect(resolved.archiveMaterials.some((m) => m.title === "Dropped Draft Article")).toBe(false);

  const withPrivate = folded.resolve(device.ctx.city.now());
  expect(withPrivate.ownPrivateMaterials.map((m) => m.title)).toEqual(["Personal Draft Article"]);
  expect(withPrivate.ownPrivateMaterials[0]?.workKind).toBe("article");
  expect(withPrivate.ownHiddenMaterials.map((m) => m.title)).toEqual(["Hidden Essay"]);

  device.dispose();
});

test("Replay and Recap lifecycles are 100% independent on hide, drop, mine, and promoted slide figure helpers", async () => {
  const device = start(dummyApp, {
    me: ADA,
    residents: [HOST, ADA, BOB, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const evRef = `${HOST}~ev-indep`;
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-indep",
    to: CITY,
    at: NOW - 100_000,
    body: {
      title: "Independent Talk",
      start: NOW - 90_000,
      end: NOW - 80_000,
      tz: "UTC",
      place: "Hall",
      about: "",
    },
  });
  device.seed(COORD, { type: "ev/review", key: evRef, to: CITY, at: NOW - 95_000, body: { ok: true } });

  const takeRef = `${ADA}~indep-take`;
  device.seed(ADA, {
    type: "tape/take",
    key: "indep-take",
    to: CITY,
    at: NOW - 75_000,
    body: {
      event: evRef,
      title: "Talk Audio",
      start: NOW - 90_000,
      end: NOW - 80_000,
      parts: [{ n: 0, file: "bafy-indep-audio", mime: "audio/mpeg", size: 1024, dur: 10_000, t0: 0, lv: "5" }],
    },
  });

  const deckRef = `${ADA}~indep-deck`;
  device.seed(ADA, {
    type: "arc/deck",
    key: "indep-deck",
    to: CITY,
    at: NOW - 70_000,
    body: {
      event: evRef,
      take: takeRef,
      title: "Independent Replay",
      pages: 6,
      files: [{ cid: "bafy-indep-slides", type: "application/pdf", size: 4096, name: "slides.pdf" }],
    },
  });

  device.seed(BOB, {
    type: "arc/article",
    key: "split-recap-en",
    to: CITY,
    at: NOW - 65_000,
    body: {
      deck: deckRef,
      lang: "en",
      file: "bafy-split-recap",
      size: 512,
    },
  });

  const workSlug = "recap-indep-work";
  const figCid = Cid.of(RAW, new Uint8Array([2, 4, 6]));
  const figBlob = { $type: "blob" as const, ref: figCid, mime: "image/png", size: 256 };
  device.seed(BOB, {
    type: "arc/file",
    key: `${workSlug}-fig-2`,
    to: CITY,
    at: NOW - 61_000,
    body: {
      kind: "image",
      title: "Slide 2",
      w: 1200,
      h: 675,
      file: { cid: figCid.toString(), type: "image/png", size: 256, name: "slide-002.png", blob: figBlob },
    },
  });
  device.seed(BOB, {
    type: "arc/article",
    key: `${workSlug}:en`,
    to: CITY,
    at: NOW - 60_000,
    body: {
      kind: "recap",
      work: workSlug,
      title: "Standalone Demos Recap",
      event: evRef,
      from: [takeRef, `${BOB}~${workSlug}-fig-2`],
      slides: { cid: "bafy-indep-slides", type: "application/pdf", size: 4096, name: "slides.pdf" },
      pages: 6,
      lang: "en",
      file: "bafy-work-recap",
      size: 640,
    },
  });
  await device.settle();

  const resolveNow = (publicOnly = false) =>
    checkUnit(archiveMaterialsUnit(CITY, ADA), device.records()).resolve(device.ctx.city.now(), undefined, { publicOnly });

  const initial = resolveNow(true);
  expect(initial.archiveMaterials.some((m) => m.ref === deckRef && isReplayMaterial(m))).toBe(true);
  expect(initial.archiveMaterials.some((m) => m.ref === `deck:${deckRef}` && isRecapMaterial(m))).toBe(true);
  const workMat = initial.archiveMaterials.find((m) => m.ref === `work:${workSlug}`);
  expect(workMat && isRecapMaterial(workMat)).toBe(true);
  expect(workMat?.article?.pages).toBe(6);
  expect(workMat?.article?.legacyPublication?.figures).toMatchObject([{ slide: 2, cid: figCid.toString() }]);
  expect(initial.archiveMaterials.some((m) => m.ref === `${BOB}~${workSlug}-fig-2`)).toBe(false);

  device.seed(ADA, { type: "arc/mark", key: deckRef, to: CITY, at: NOW - 50_000, body: { to: "drop" } });
  await device.settle();

  const heldAfterDeckDrop = device.records();
  const visibleArts = archiveArticlesFromHeld(heldAfterDeckDrop, device.ctx.city.now());
  expect(visibleArts.map((a) => a.key).sort()).toEqual([`${workSlug}:en`]);

  const afterDeckDropPub = resolveNow(true);
  expect(afterDeckDropPub.archiveMaterials.some((m) => m.ref === deckRef)).toBe(false);
  expect(afterDeckDropPub.archiveMaterials.some((m) => m.ref === `deck:${deckRef}`)).toBe(false);
  expect(afterDeckDropPub.archiveMaterials.some((m) => m.ref === `work:${workSlug}`)).toBe(true);

  device.seed(ADA, { type: "arc/mark", key: deckRef, to: CITY, at: NOW - 48_000, body: { to: "hide" } });
  await device.settle();
  expect(resolveNow(true).archiveMaterials.some((m) => m.ref === `deck:${deckRef}`)).toBe(false);

  device.seed(ADA, { type: "arc/mark", key: `deck:${deckRef}`, to: CITY, at: NOW - 46_000, body: { to: "open" } });
  await device.settle();
  expect(resolveNow(true).archiveMaterials.some((m) => m.ref === deckRef)).toBe(false);
  expect(resolveNow(true).archiveMaterials.some((m) => m.ref === `deck:${deckRef}`)).toBe(true);

  device.seed(ADA, { type: "arc/mark", key: deckRef, to: CITY, at: NOW - 45_000, body: { to: "open" } });
  device.seed(ADA, { type: "arc/mark", key: `deck:${deckRef}`, to: CITY, at: NOW - 40_000, body: { to: "hide" } });
  await device.settle();

  const afterSplitHide = resolveNow(true);
  const reopenedDeck = afterSplitHide.archiveMaterials.find((m) => m.ref === deckRef);
  expect(reopenedDeck).toBeDefined();
  expect(reopenedDeck?.deck?.pairedRecapId).toBe(`arc:work:${workSlug}`);
  expect(afterSplitHide.archiveMaterials.some((m) => m.ref === `deck:${deckRef}`)).toBe(false);
  expect(afterSplitHide.archiveMaterials.some((m) => m.ref === `work:${workSlug}`)).toBe(true);

  device.dispose();
});

test("archiveMaterialsUnit strips city self-credits from both arc/article records and coordinator arc/sharer overrides", async () => {
  const realCity = "did:web:city.example";
  const speakerDid = "did:web:tom.example";
  expect(isCitySelfCredit({ did: realCity, roleName: "Editor" }, { did: realCity, label: "Zuzalu ChiangMai" })).toBe(true);
  expect(
    isCitySelfCredit({ name: "ZuChiangMai", type: "Organization", roleName: "Editor" }, { did: realCity, label: "Zuzalu ChiangMai" }),
  ).toBe(true);
  expect(
    withoutCityCreators(
      [
        { did: speakerDid, name: "Tom Sanderson", type: "Person", roleName: "Speaker" },
        { name: "ZuChiangMai", type: "Organization", roleName: "Editor" },
        { did: realCity, roleName: "Editor" },
      ],
      { did: realCity, label: "Zuzalu ChiangMai" },
    ),
  ).toEqual([{ did: speakerDid, name: "Tom Sanderson", type: "Person", roleName: "Speaker" }]);

  const device = start(dummyApp, {
    me: ADA,
    city: realCity,
    label: "Zuzalu ChiangMai",
    residents: [ADA, speakerDid, COORD],
    roles: ["coordinator"],
    now: NOW,
  });
  device.office("coordinator", [COORD]);
  const evRef = `${HOST}~ev-red-light`;
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-red-light",
    to: realCity,
    at: NOW - 100_000,
    body: {
      title: "Red Light Therapy Talk",
      start: NOW - 90_000,
      end: NOW - 80_000,
      tz: "UTC",
      place: "Hall",
      about: "",
    },
  });
  device.seed(COORD, { type: "ev/review", key: evRef, to: realCity, at: NOW - 95_000, body: { ok: true } });
  const artCid = Cid.of(RAW, utf8("recap-json"));
  const workSlug = "red-light-dosing-boundaries";
  const workKey = `work:${workSlug}`;
  device.seed(realCity, {
    type: "arc/article",
    key: `${workSlug}:zh-Hans`,
    to: realCity,
    at: NOW - 20_000,
    body: {
      kind: "recap",
      work: workSlug,
      event: evRef,
      title: "红光剂量边界",
      lang: "zh-Hans",
      file: artCid.toString(),
      size: 10,
      creator: [
        { did: speakerDid, name: "Tom Sanderson", type: "Person", roleName: "Speaker" },
        { name: "ZuChiangMai", type: "Organization", roleName: "Editor" },
      ],
    },
  });
  device.seed(COORD, {
    type: "arc/sharer",
    key: archiveCreatorKey(workKey),
    to: realCity,
    at: NOW - 30_000,
    body: {
      credits: {
        creator: [
          { did: speakerDid, name: "Tom Sanderson", type: "Person", roleName: "Speaker" },
          { name: "ZuChiangMai", type: "Organization", roleName: "Editor" },
        ],
      },
    },
  });
  device.seed(COORD, {
    type: "arc/sharer",
    key: archiveCreatorKey(`${realCity}~${workSlug}:zh-Hans`, true),
    to: realCity,
    at: NOW - 10_000,
    body: {
      credits: {
        creator: [
          { did: speakerDid, name: "Tom Sanderson", type: "Person", roleName: "Speaker" },
          { name: "ZuChiangMai", type: "Organization", roleName: "Editor" },
        ],
      },
    },
  });
  await device.settle();

  const resolved = checkUnit(archiveMaterialsUnit(realCity), device.records()).resolve(device.ctx.city.now(), undefined, {
    publicOnly: true,
  });
  const recap = resolved.archiveMaterials.find((m) => m.ref === workKey);
  expect(recap?.creator).toEqual([{ did: speakerDid, name: "Tom Sanderson", type: "Person", roleName: "Speaker" }]);
  expect(recap?.article?.articles[0]?.creator).toEqual([{ did: speakerDid, name: "Tom Sanderson", type: "Person", roleName: "Speaker" }]);
  device.dispose();
});
