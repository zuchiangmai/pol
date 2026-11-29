import { blobRef } from "@pol/zu";
import { expect, test } from "vitest";
import {
  formatLivePackForMinutes,
  formatLiveReportSummary,
  LIVE_PACK_TYPE,
  LiveHides,
  type LivePackFile,
  LiveReports,
  livePackBytes,
  liveReportArchiveKey,
  readLivePack,
  utf8,
} from "../src/index.ts";

const SAMPLE_PACK: LivePackFile = {
  v: 1,
  event: {
    id: "did:zu:host~ev1",
    title: "周三夜话：雨季公共空间怎么续",
    start: 1_764_417_600_000,
    end: 1_764_423_000_000,
    tz: "Asia/Bangkok",
    place: "一楼客厅",
  },
  archivedAt: 1_764_423_600_000,
  people: 28,
  says: 4,
  undecided: 2,
  agreeId: "did:zu:lin~q1",
  views: [
    {
      id: 1,
      slot: 0,
      name: "只留一楼客厅",
      n: 15,
      say: "降低淡季固定租金，预算补贴共学晚餐。",
      quoteIds: ["did:zu:chen~q2", "did:zu:aze~q3"],
    },
    {
      id: 2,
      slot: 1,
      name: "二楼按月认领工位",
      n: 11,
      say: "凑够八张固定书桌即可自负盈亏。",
      quoteIds: ["did:zu:gu~q4"],
    },
  ],
  looseIds: [],
  quotes: [
    { id: "did:zu:lin~q1", by: "did:zu:lin", at: 1_764_419_280_000, text: "先把周三固定共学跑起来。", ups: 23 },
    { id: "did:zu:chen~q2", by: "did:zu:chen", at: 1_764_418_448_000, text: "整栋月租在淡季压力太重。", ups: 11 },
    { id: "did:zu:aze~q3", by: "did:zu:aze", at: 1_764_418_895_000, text: "大型分享去借隔壁投影厅即可。", ups: 9 },
    { id: "did:zu:gu~q4", by: "did:zu:gu", at: 1_764_418_782_000, text: "白天写代码需要二楼安静工位。", ups: 8, anon: true },
  ],
};

test("livePackBytes is byte-deterministic regardless of input property insertion order and round-trips via readLivePack", () => {
  const bytesA = livePackBytes(SAMPLE_PACK);
  const reordered: LivePackFile = {
    quotes: SAMPLE_PACK.quotes.map((q) => ({
      ups: q.ups,
      text: q.text,
      at: q.at,
      by: q.by,
      id: q.id,
      ...(q.anon ? { anon: true } : {}),
    })),
    looseIds: [...SAMPLE_PACK.looseIds],
    views: SAMPLE_PACK.views.map((v) => ({
      quoteIds: [...v.quoteIds],
      say: v.say,
      n: v.n,
      name: v.name,
      slot: v.slot,
      id: v.id,
    })),
    ...(SAMPLE_PACK.agreeId !== undefined ? { agreeId: SAMPLE_PACK.agreeId } : {}),
    undecided: SAMPLE_PACK.undecided,
    says: SAMPLE_PACK.says,
    people: SAMPLE_PACK.people,
    archivedAt: SAMPLE_PACK.archivedAt,
    event: {
      ...(SAMPLE_PACK.event.place !== undefined ? { place: SAMPLE_PACK.event.place } : {}),
      ...(SAMPLE_PACK.event.tz !== undefined ? { tz: SAMPLE_PACK.event.tz } : {}),
      end: SAMPLE_PACK.event.end,
      start: SAMPLE_PACK.event.start,
      title: SAMPLE_PACK.event.title,
      id: SAMPLE_PACK.event.id,
    },
    v: 1,
  };
  const bytesB = livePackBytes(reordered);
  expect(bytesA).toEqual(bytesB);
  expect(readLivePack(bytesA)).toEqual(SAMPLE_PACK);
});

test("readLivePack returns undefined on corrupt bytes or unsupported versions", () => {
  expect(readLivePack(new Uint8Array([0xff, 0xfe]))).toBeUndefined();
  expect(readLivePack(utf8("not-json"))).toBeUndefined();
  expect(readLivePack(utf8(JSON.stringify({ v: 2 })))).toBeUndefined();
});

test("LiveReports and LiveHides validate canonical record bodies and blob references", () => {
  const bytes = livePackBytes(SAMPLE_PACK);
  const ref = blobRef(bytes, LIVE_PACK_TYPE);
  const body = {
    event: SAMPLE_PACK.event.id,
    title: "现场讨论",
    about: "围绕雨季续租与共学节奏的现场讨论。",
    archivedAt: SAMPLE_PACK.archivedAt,
    people: 28,
    says: 4,
    undecided: 2,
    agree: "先把周三固定共学跑起来。",
    views: SAMPLE_PACK.views.map((v) => ({ id: v.id, slot: v.slot, name: v.name, n: v.n, say: v.say })),
    pack: { file: ref.ref.toString(), size: bytes.byteLength, blob: ref },
  };
  expect(LiveReports.fits(body)).toBe(true);
  expect(LiveHides.fits({})).toBe(true);
  expect(liveReportArchiveKey("did:zu:host~ev1")).toBe("live-did:zu:host~ev1");
});

test("formatLiveReportSummary and formatLivePackForMinutes align timestamps to recording start and omit hidden quotes", () => {
  const summary = formatLiveReportSummary({
    title: "现场讨论",
    about: "围绕雨季续租的现场讨论。",
    people: 28,
    says: 4,
    agree: "先把周三固定共学跑起来。",
    views: SAMPLE_PACK.views.map((v) => ({ id: v.id, slot: v.slot, name: v.name, n: v.n, say: v.say })),
  });
  expect(summary).toContain("围绕雨季续租的现场讨论。");
  expect(summary).toContain("先把周三固定共学跑起来。");
  expect(summary).toContain("只留一楼客厅（15 人）");

  const text = formatLivePackForMinutes(
    SAMPLE_PACK,
    new Set(["did:zu:aze~q3"]),
    (did) => (did === "did:zu:lin" ? "林夏" : did === "did:zu:chen" ? "陈默" : "顾言"),
    SAMPLE_PACK.event.start,
  );
  expect(text).toContain("28:00 林夏（23 赞）：先把周三固定共学跑起来。");
  expect(text).toContain("14:08 陈默（11 赞）：整栋月租在淡季压力太重。");
  expect(text).toContain("19:42 匿名（8 赞）：白天写代码需要二楼安静工位。");
  expect(text).not.toContain("借隔壁投影厅");
});
