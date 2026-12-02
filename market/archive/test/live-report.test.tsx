// @vitest-environment happy-dom

import {
  cell,
  LIVE_PACK_TYPE,
  type LivePackFile,
  livePackBytes,
  liveReportArchiveKey,
  TAPE_FILE_TYPE,
  transcriptBytes,
} from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { domain } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { blobRef } from "@pol/zu";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ArchivePage } from "../src/client/page.tsx";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";
import { choose, faceOf, kit, openMenu, settle } from "./screens/draw.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 10, 29, 14, 0, 0);
const EV_START = NOW - 5_400_000;
const EV_END = NOW - 600_000;
const EVENT_REF = `${HOST}~ev1`;

const PACK: LivePackFile = {
  v: 1,
  event: {
    id: EVENT_REF,
    title: "周三夜话",
    start: EV_START,
    end: EV_END,
    tz: "UTC",
    place: "一楼客厅",
  },
  archivedAt: NOW - 300_000,
  people: 12,
  says: 5,
  undecided: 1,
  agreeId: `${ADA}~q1111111`,
  views: [
    {
      id: 1,
      slot: 0,
      name: "只留一楼客厅",
      n: 7,
      say: "降低淡季固定支出，把预算留给晚餐。",
      quoteIds: [`${BOB}~q2222222`, `${ADA}~q3333333`, `${BOB}~q4444444`],
    },
    {
      id: 2,
      slot: 1,
      name: "按月认领二楼工位",
      n: 4,
      say: "凑够八席即可自负盈亏。",
      quoteIds: [`${ADA}~q5555555`],
    },
  ],
  looseIds: [],
  quotes: [
    { id: `${ADA}~q1111111`, by: ADA, at: EV_START + 600_000, text: "先把周三固定共学跑起来。", ups: 10 },
    { id: `${BOB}~q2222222`, by: BOB, at: EV_START + 900_000, text: "整栋房租淡季压力太大。", ups: 6 },
    { id: `${ADA}~q3333333`, by: ADA, at: EV_START + 1_200_000, text: "一楼院子够坐二十五人。", ups: 5 },
    { id: `${BOB}~q4444444`, by: BOB, at: EV_START + 1_500_000, text: "省下的钱补贴每周共学晚餐。", ups: 3 },
    { id: `${ADA}~q5555555`, by: ADA, at: EV_START + 1_800_000, text: "白天写代码需要二楼安静工位。", ups: 4 },
  ],
};

let mounted: Root | undefined;
afterEach(() => {
  if (mounted) act(() => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
});

test("a standalone live/report folds onto its event without remote pack reads until loadReports is asked, and omits post-archive live/hide quotes cleanly", async () => {
  const device = start(archive, { me: ADA, residents: [HOST, ADA, BOB, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: EV_START - 60_000,
    body: { title: "周三夜话", start: EV_START, end: EV_END, place: "客厅", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: EVENT_REF, to: CITY, at: EV_START - 50_000, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${EVENT_REF}~archive`,
    to: CITY,
    at: EV_START - 40_000,
    body: { event: EVENT_REF, capability: "archive", enabled: true },
  });

  const packBytes = livePackBytes(PACK);
  const packBlob = blobRef(packBytes, LIVE_PACK_TYPE);
  const packCid = String(packBlob.ref);

  let readCalls = 0;
  const origState = device.ctx.files.state;
  const origRead = device.ctx.files.read;
  device.ctx.files.state = async (cid: string) => (cid === packCid ? "absent" : origState(cid));
  device.ctx.files.read = async (cid: string) => {
    if (cid === packCid) {
      readCalls += 1;
      return packBytes.slice();
    }
    return origRead(cid);
  };

  device.seed(BOB, {
    type: "live/report",
    key: EVENT_REF,
    to: CITY,
    at: NOW - 200_000,
    body: {
      event: EVENT_REF,
      title: "伪造报告",
      archivedAt: NOW - 100_000,
      people: 1,
      says: 1,
      pack: { file: packCid, size: packBytes.byteLength, blob: packBlob },
    },
  });

  device.seed(HOST, {
    type: "live/report",
    key: EVENT_REF,
    to: CITY,
    at: NOW - 300_000,
    body: {
      event: EVENT_REF,
      title: "现场讨论",
      about: "围绕雨季空间续租的现场讨论。",
      archivedAt: PACK.archivedAt,
      people: PACK.people,
      says: PACK.says,
      undecided: PACK.undecided,
      agree: "先把周三固定共学跑起来。",
      views: PACK.views.map((v) => ({ id: v.id, slot: v.slot, name: v.name, n: v.n, say: v.say })),
      pack: { file: packCid, size: packBytes.byteLength, blob: packBlob },
    },
  });

  const audioBytes = new Uint8Array([82, 73, 70, 70, 0, 1]);
  const audioBlob = blobRef(audioBytes, "audio/wav");
  device.seed(HOST, {
    type: "tape/take",
    key: "take1",
    to: CITY,
    at: EV_START,
    body: {
      event: EVENT_REF,
      title: "周三夜话",
      start: EV_START,
      parts: [
        {
          n: 0,
          file: String(audioBlob.ref),
          size: audioBytes.byteLength,
          t0: 0,
          dur: 3_600_000,
          mime: "audio/wav",
          lv: "468",
          blob: audioBlob,
        },
      ],
    },
  });

  device.online(true);
  await device.settle();
  const api = device.model<ArchiveModel>("archive");

  expect(readCalls).toBe(0);
  const synthRef = `${HOST}~${liveReportArchiveKey(EVENT_REF)}`;
  const reportBlockId = idOf(synthRef);
  const chanId = idOf(EVENT_REF);
  const snapBefore = api.sources.archive.getSnapshot();
  expect(snapBefore.blocks.get(reportBlockId)?.kind).toBe("report");
  expect(snapBefore.blocks.get(reportBlockId)?.title).toBe("现场讨论");
  expect(snapBefore.reports?.get(`${HOST}~${EVENT_REF}`)?.pack).toBeUndefined();

  device.seed(HOST, { type: "live/hide", key: `${ADA}~q3333333`, to: CITY, at: NOW - 50_000, body: {} });
  await device.settle();

  const loadCalls: string[][] = [];
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  const baseFace = faceOf({});
  const props = {
    ...kit(),
    ...baseFace,
    useArchive: hookOf(api.sources.archive),
    useNames: hookOf(cell({ of: (did: string) => (did === ADA ? "林夏" : did === BOB ? "陈默" : "张伟") })),
    loadReports: async (ids?: readonly string[]) => {
      loadCalls.push([...(ids ?? [])]);
      await api.loadReports?.(ids);
    },
    sub: `c/${chanId}/b/${reportBlockId}`,
    t: domain("archive"),
  };

  await act(async () => mounted?.render(createElement(ArchivePage, props)));
  await settle();

  expect(loadCalls).toEqual([[`${HOST}~${EVENT_REF}`]]);
  expect(readCalls).toBe(1);
  expect(box.textContent).toContain("12 人参与 · 4 条想法");
  expect(box.textContent).toContain("先把周三固定共学跑起来。");
  expect(box.textContent).toContain("只留一楼客厅");
  expect(box.textContent).not.toContain("一楼院子够坐二十五人。");
  expect(box.textContent).not.toContain("[r]");

  expect(box.querySelector(".ar-bside .ar-btitle")?.textContent).toBe("现场讨论");
  expect(box.querySelector(".ar-bside .ar-about")?.textContent).toBe("围绕雨季空间续租的现场讨论。");

  const jump = box.querySelector<HTMLAnchorElement>(".ar-lr-jump");
  expect(jump?.getAttribute("href")).toContain(`?t=600`);

  expect(box.textContent).toContain("整栋房租淡季压力太大。");
  expect(box.textContent).toContain("省下的钱补贴每周共学晚餐。");
});

test("生成纪要 combines the event's tape/take transcript and live/report discussion on a shared timeline with dual provenance", async () => {
  const designPayloads: Record<string, unknown>[] = [];
  const device = start(archive, {
    me: HOST,
    residents: [HOST, ADA, BOB, COORD],
    now: NOW,
    services: {
      ai: async () => ({
        text: JSON.stringify({ title: "周三夜话合流纪要", text: "一、先稳住周三固定共学（10:00 林夏）\n二、二楼工位接龙认领" }),
        model: "m",
        tokens: 40,
        cut: false,
      }),
    },
  });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: EV_START - 60_000,
    body: { title: "周三夜话", start: EV_START, end: EV_END, place: "客厅", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: EVENT_REF, to: CITY, at: EV_START - 50_000, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${EVENT_REF}~archive`,
    to: CITY,
    at: EV_START - 40_000,
    body: { event: EVENT_REF, capability: "archive", enabled: true },
  });

  const trBytes = transcriptBytes({
    segs: [
      { t: 570_000, d: 8000, sp: "S1", text: "今天我们算一下雨季二楼房租和公共客厅的使用率。" },
      { t: 890_000, d: 6000, sp: "S2", text: "如果常住的人愿意按月认领二楼固定书桌，其实可以覆盖差价。" },
    ],
  });
  const trBlob = blobRef(trBytes, TAPE_FILE_TYPE);
  const trCid = String(trBlob.ref);

  const audioBytes = new Uint8Array([82, 73, 70, 70, 0, 1]);
  const audioBlob = blobRef(audioBytes, "audio/wav");
  device.seed(HOST, {
    type: "tape/take",
    key: "take1",
    to: CITY,
    at: EV_START,
    body: {
      event: EVENT_REF,
      title: "录音 · 周三夜话",
      start: EV_START,
      speakers: [
        { sp: "S1", name: "张伟" },
        { sp: "S2", name: "顾言" },
      ],
      parts: [
        {
          n: 0,
          file: String(audioBlob.ref),
          size: audioBytes.byteLength,
          t0: 0,
          dur: 3_600_000,
          mime: "audio/wav",
          lv: "468",
          blob: audioBlob,
        },
      ],
      text: { file: trCid, size: trBytes.byteLength, blob: trBlob },
    },
  });

  const packBytes = livePackBytes(PACK);
  const packBlob = blobRef(packBytes, LIVE_PACK_TYPE);
  const packCid = String(packBlob.ref);
  device.seed(HOST, {
    type: "live/report",
    key: EVENT_REF,
    to: CITY,
    at: NOW - 300_000,
    body: {
      event: EVENT_REF,
      title: "现场讨论",
      about: "围绕雨季空间续租的现场讨论。",
      archivedAt: PACK.archivedAt,
      people: PACK.people,
      says: PACK.says,
      undecided: PACK.undecided,
      agree: "先把周三固定共学跑起来。",
      views: PACK.views.map((v) => ({ id: v.id, slot: v.slot, name: v.name, n: v.n, say: v.say })),
      pack: { file: packCid, size: packBytes.byteLength, blob: packBlob },
    },
  });

  const origState = device.ctx.files.state;
  const origRead = device.ctx.files.read;
  device.ctx.files.state = async (cid: string) => (cid === trCid || cid === packCid ? "absent" : origState(cid));
  device.ctx.files.read = async (cid: string) => {
    if (cid === trCid) return trBytes.slice();
    if (cid === packCid) return packBytes.slice();
    return origRead(cid);
  };

  device.online(true);
  await device.settle();
  const api = device.model<ArchiveModel>("archive");

  const chanId = idOf(EVENT_REF);
  const reportSynthRef = `${HOST}~${liveReportArchiveKey(EVENT_REF)}`;
  const reportBlockId = idOf(reportSynthRef);

  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  const baseFace = faceOf({});
  const props = {
    ...kit(),
    ...baseFace,
    useArchive: hookOf(api.sources.archive),
    useNames: hookOf(cell({ of: (did: string) => (did === ADA ? "林夏" : did === BOB ? "陈默" : "张伟") })),
    loadTapes: (ids?: readonly string[]) => api.loadTapes?.(ids) ?? Promise.resolve(),
    loadReports: (ids?: readonly string[]) => api.loadReports?.(ids) ?? Promise.resolve(),
    design: async (payload: unknown) => {
      designPayloads.push(payload as Record<string, unknown>);
      return api.design(payload);
    },
    addText: (cId: string, title: string, body: string, from: readonly string[], priv: boolean) =>
      api.addItem(cId, { kind: "text", title, body, from }, priv),
    sub: `c/${chanId}/b/${reportBlockId}`,
    t: domain("archive"),
  };

  await act(async () => mounted?.render(createElement(ArchivePage, props)));
  await settle();

  await choose(await openMenu(box), "生成纪要");

  expect(designPayloads).toHaveLength(1);
  const mats = designPayloads[0]?.materials as { name: string; text: string }[];
  expect(mats).toHaveLength(2);
  const combined = mats.map((m) => m.text).join("\n---\n");
  expect(combined).toContain("9:30 张伟：今天我们算一下雨季二楼房租和公共客厅的使用率。");
  expect(combined).toContain("10:00 林夏（10 赞）：先把周三固定共学跑起来。");
  expect(combined).toContain("观点：只留一楼客厅（7 人）");

  const sheet = document.body.querySelector(".ui-sheet");
  const putBtn = [...(sheet?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "添加到本场活动");
  expect(putBtn?.hasAttribute("disabled")).toBe(false);
  await act(async () => putBtn?.click());
  await settle();

  const items = device.records("arc/item");
  expect(items).toHaveLength(1);
  expect(items[0]?.body).toMatchObject({
    kind: "note",
    title: "周三夜话合流纪要",
    event: EVENT_REF,
    from: expect.arrayContaining([reportSynthRef, `${HOST}~tape-take1`]),
  });
});

test("LiveReportView renders 匿名 for anonymous quotes and real names for named quotes", async () => {
  const { agreeId: _dropAgree, ...basePack } = PACK;
  const anonPack: LivePackFile = {
    ...basePack,
    views: [],
    looseIds: [`${CITY}~anon1`, `${BOB}~named2`],
    quotes: [
      { id: `${CITY}~anon1`, by: "", at: EV_START + 600_000, text: "匿名反馈建议", ups: 4, anon: true },
      { id: `${BOB}~named2`, by: BOB, at: EV_START + 900_000, text: "实名补充意见", ups: 2 },
    ],
  };
  const device = start(archive, { me: ADA, residents: [HOST, ADA, BOB, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: EV_START - 60_000,
    body: { title: "周三夜话", start: EV_START, end: EV_END, place: "客厅", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: EVENT_REF, to: CITY, at: EV_START - 50_000, body: { ok: true } });
  const bytes = livePackBytes(anonPack);
  const blob = blobRef(bytes, LIVE_PACK_TYPE);
  const cid = String(blob.ref);
  const origRead = device.ctx.files.read;
  const origState = device.ctx.files.state;
  device.ctx.files.state = async (id: string) => (id === cid ? "sent" : origState(id));
  device.ctx.files.read = async (id: string) => (id === cid ? bytes.slice() : origRead(id));
  device.seed(HOST, {
    type: "live/report",
    key: EVENT_REF,
    to: CITY,
    at: NOW - 300_000,
    body: {
      event: EVENT_REF,
      title: "匿名与署名现场",
      archivedAt: NOW - 300_000,
      people: 4,
      says: 2,
      pack: { file: String(blob.ref), size: bytes.length, blob },
    },
  });
  device.online(true);
  await device.settle();
  const api = device.model<ArchiveModel>("archive");
  const chanId = idOf(EVENT_REF);
  const reportBlockId = idOf(`${HOST}~${liveReportArchiveKey(EVENT_REF)}`);

  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  await act(async () =>
    mounted?.render(
      createElement(ArchivePage, {
        ...kit(),
        ...faceOf({}),
        useArchive: hookOf(api.sources.archive),
        useNames: hookOf(cell({ of: (did: string) => (did === BOB ? "陈默" : "林夏") })),
        loadReports: (ids?: readonly string[]) => api.loadReports?.(ids) ?? Promise.resolve(),
        sub: `c/${chanId}/b/${reportBlockId}`,
        t: domain("archive"),
      }),
    ),
  );
  await settle();

  const rows = [...box.querySelectorAll(".ar-lr-slip")].map((li) => ({
    text: li.querySelector("p")?.textContent,
    by: li.querySelector(".ar-lr-by span")?.textContent,
  }));
  expect(rows).toEqual([
    { text: "匿名反馈建议", by: expect.stringMatching(/^匿名 · /) },
    { text: "实名补充意见", by: expect.stringMatching(/^陈默 · /) },
  ]);
});
