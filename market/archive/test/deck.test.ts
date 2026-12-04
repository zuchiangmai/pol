import { type FakeService, start } from "@pol/app-kit/testing";
import { applyLanguages, appWords } from "@pol/locale/words";
import { describe, expect, test } from "vitest";
import {
  buildAlignPayload,
  buildArticlePayload,
  defaultArticle,
  draftFlips,
  evenFlips,
  formatDeckTranscriptText,
  joins,
  paragraphs,
  parseAlignResult,
  parseArticleResult,
  sections,
  trLines,
} from "../src/client/lib/flip.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, ArcTape } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ALICE = "did:zu:alice";
const COORD = "did:zu:coord";
const VISITOR = "did:zu:visitor";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const EVENT = idOf(`${HOST}~ev1`);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x10]);

function open(options: { me?: string; services?: Record<string, FakeService>; offline?: boolean } = {}) {
  const device = start(archive, {
    me: options.me ?? ALICE,
    residents: [HOST, ALICE, COORD],
    now: NOW,
    ...(options.offline ? { offline: true } : {}),
    ...(options.services ? { services: options.services } : {}),
  });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: NOW - 100_000_000,
    body: {
      title: "The Future Is Tradable",
      about: "",
      start: NOW - 86_400_000,
      end: NOW - 80_000_000,
      place: "4Seas",
      tz: "Asia/Bangkok",
    },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~ev1`, to: CITY, at: NOW - 99_000_000, body: { ok: true } });
  const api = device.model<ArchiveModel>("archive");
  const read = async (): Promise<Archive> => {
    if (!options.offline) device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };
  return { device, api, read };
}

describe("slide transcript (arc/deck), collaborative flips (arc/flip), and AI translation (arc/tr)", () => {
  test("folds migrated arc/deck with missing event by inheriting take.event and reading baseline turns", async () => {
    const { device, read } = open();
    const evRef = `${HOST}~ev1`;
    const takeRef = `${ALICE}~t1`;
    const deckRef = `${ALICE}~d1`;
    device.seed(ALICE, {
      type: "tape/take",
      key: "t1",
      to: CITY,
      at: NOW - 50_000,
      body: {
        event: evRef,
        title: "The Future Is Tradable",
        start: NOW - 86_400_000,
        end: NOW - 85_000_000,
        parts: [{ n: 0, file: "bafy-a1", size: 100, t0: 0, dur: 120_000, mime: "audio/webm", lv: "445566" }],
        turns: [
          {
            deck: deckRef,
            flips: [
              { t: 0, page: 1 },
              { t: 45_000, page: 2 },
            ],
            end: 120_000,
          },
        ],
      },
    });
    device.seed(ALICE, {
      type: "arc/deck",
      key: "d1",
      to: CITY,
      at: NOW - 40_000,
      body: {
        title: "From Event Markets to Information Finance",
        pages: 18,
        files: [{ cid: "bafy-pdf1", type: "application/pdf", size: 2048, name: "infofi.pdf" }],
        take: takeRef,
      },
    });

    const w = await read();
    const deck = [...w.blocks.values()].find((b) => b.kind === "deck");
    expect(deck).toBeDefined();
    expect(deck?.title).toBe("From Event Markets to Information Finance");
    expect(deck?.take).toBe(takeRef);
    expect(deck?.pages).toBe(18);
    expect(deck?.dur).toBe(120_000);
    expect(deck?.event).toBe(EVENT);
    expect(w.chans.get(deck?.event ?? "")?.title).toBe("The Future Is Tradable");
    expect(deck?.flip).toEqual({
      flips: [
        { t: 0, page: 1 },
        { t: 45_000, page: 2 },
      ],
      end: 120_000,
      src: "auto",
    });
  });

  test("collaborative arc/flip accepts coordinator/author edits and rejects unauthorized visitors", async () => {
    const { device, api, read } = open({ me: COORD });
    const deckRef = `${ALICE}~d1`;
    device.seed(ALICE, {
      type: "arc/deck",
      key: "d1",
      to: CITY,
      at: NOW - 40_000,
      body: {
        title: "Opening Slides",
        pages: 10,
        files: [{ cid: "bafy-pdf2", type: "application/pdf", size: 1024, name: "open.pdf" }],
        event: `${HOST}~ev1`,
      },
    });
    device.seed(VISITOR, {
      type: "arc/flip",
      key: deckRef,
      to: CITY,
      at: NOW - 10_000,
      body: { flips: [{ t: 0, page: 9 }], end: 60_000, src: "hand" },
    });

    let w = await read();
    const deck = [...w.blocks.values()].find((b) => b.kind === "deck");
    if (!deck) throw new Error("expected deck block");
    expect(deck.flip).toBeUndefined();
    expect(deck.may.flip).toBe(true);

    await api.saveFlips?.(
      deck.id,
      [
        { t: 0, page: 1 },
        { t: 20_000, page: 2 },
      ],
      90_000,
    );
    w = await read();
    expect(w.blocks.get(deck.id)?.flip).toEqual({
      flips: [
        { t: 0, page: 1 },
        { t: 20_000, page: 2 },
      ],
      end: 90_000,
      src: "hand",
    });
  });

  test("addDeck creates a standalone slide transcript from local audio + PDF even offline", async () => {
    const { api, read } = open({ me: ALICE, offline: true });
    let w = await read();
    expect(w.chans.has(EVENT)).toBe(true);

    const deckId = await api.addDeck?.(EVENT, {
      title: "Supplement Stack Sync",
      bytes: PDF,
      type: "application/pdf",
      name: "stack.pdf",
      pages: 3,
      audio: { bytes: MP3, mime: "audio/mpeg", dur: 180_000, name: "stack.mp3" },
      flips: [
        { t: 0, page: 1 },
        { t: 60_000, page: 2 },
        { t: 120_000, page: 3 },
      ],
      end: 180_000,
    });
    if (!deckId) throw new Error("expected created deckId");

    w = await read();
    const created = w.blocks.get(deckId);
    expect(created?.kind).toBe("deck");
    expect(created?.pages).toBe(3);
    expect(created?.take).toBeTruthy();
    expect(created?.flip?.flips).toHaveLength(3);
    expect(created?.event).toBe(EVENT);
  });

  test("translateTake translates transcript via svc.ai and persists arc/tr overlay into ArcTape.langs", async () => {
    const ai: FakeService = async () => ({
      text: JSON.stringify({
        segs: [
          { t: 0, text: "预测市场是社区的认知引擎。" },
          { t: 10_000, text: "每一页幻灯片都与完整逐字稿同步。" },
        ],
      }),
      cut: false,
    });
    const { device, api, read } = open({ me: ALICE, services: { ai } });
    const trBytes = new TextEncoder().encode(
      JSON.stringify({
        segs: [
          { t: 0, d: 4000, sp: "1", text: "Prediction markets are epistemic engines." },
          { t: 10_000, d: 5000, sp: "1", text: "Every slide stays synced with the full transcript." },
        ],
      }),
    );
    const keptTr = await device.ctx.files.put(trBytes, "application/json");
    const takeRef = `${ALICE}~take-tr`;
    device.seed(ALICE, {
      type: "tape/take",
      key: "take-tr",
      to: CITY,
      at: NOW - 30_000,
      body: {
        event: `${HOST}~ev1`,
        title: "InfoFi Talk",
        start: NOW - 86_400_000,
        end: NOW - 85_900_000,
        text: { file: keptTr.cid, size: trBytes.length, blob: keptTr.ref },
      },
    });

    await read();
    await api.loadTapes?.([takeRef]);
    const progress: [number, number][] = [];
    const res = await api.translateTake?.(takeRef, "zh-Hans", (done, total) => progress.push([done, total]));
    expect(res).toEqual({ done: 2, total: 2 });
    expect(progress[0]).toEqual([0, 2]);
    expect(progress.at(-1)).toEqual([2, 2]);

    const w = await read();
    const tp = w.tapes.get(takeRef);
    expect(tp?.langs.get("zh-Hans")?.get(0)?.text).toBe("预测市场是社区的认知引擎。");
    expect(tp?.langs.get("zh-Hans")?.get(10_000)?.text).toBe("每一页幻灯片都与完整逐字稿同步。");
  });

  test("lib/flip helpers group sections, heal joins, align slide text via DP, and project translations", async () => {
    const segs = [
      { t: 0, d: 3000, sp: "1", text: "Welcome to Chiang Mai decentralized" },
      { t: 3100, d: 3000, sp: "1", text: "prediction markets and information finance." },
      { t: 15_000, d: 4000, sp: "1", text: "Now look at architecture layer two curation." },
    ];
    expect(joins(segs)).toEqual(["", " ", " "]);
    const aligned = draftFlips(["Chiang Mai prediction markets", "Architecture layer two curation"], segs);
    if (!aligned) throw new Error("expected aligned flips");
    expect(aligned.flips.map((f) => f.page)).toEqual([1, 2]);

    const grouped = sections(segs, { flips: aligned.flips, end: aligned.end, src: "auto" }, 3);
    expect(grouped.secs).toHaveLength(2);
    expect(grouped.missing).toEqual([3]);
    expect(paragraphs(segs, grouped.secs[0]?.idx ?? [])).toHaveLength(1);

    const fallback = evenFlips(3, 90_000);
    expect(fallback?.flips.map((f) => f.t)).toEqual([0, 30_000, 60_000]);

    const mockTape: ArcTape = {
      id: "t",
      by: ALICE,
      event: "",
      at: 0,
      dur: 20_000,
      parts: [],
      marks: [],
      segs,
      names: new Map(),
      langs: new Map([
        [
          "zh-Hans",
          new Map([
            [0, { text: "欢迎来到清迈", of: segs[0]?.text ?? "" }],
            [3100, { text: "旧译文", of: "different original" }],
          ]),
        ],
      ]),
      tr: "",
      trText: [],
    };
    const projected = trLines(mockTape, "zh-Hans");
    expect(projected.map((x) => x.state)).toEqual(["ok", "stale", "none"]);

    await applyLanguages(["zh-Hans"]);
    const exported = formatDeckTranscriptText(mockTape, grouped.secs, projected, "InfoFi Talk", "zh-Hans", appWords("archive"));
    expect(exported).toContain("=== 第 1 页 (0:00–0:03) ===");
    expect(exported).toContain("欢迎来到清迈");

    const art = defaultArticle(mockTape, grouped.secs, projected, "zh-Hans", joins(segs), grouped.missing);
    expect(art.ai).toBe(false);
    expect(art.collapsed).toEqual([3]);
    expect(art.sections).toHaveLength(2);
  });

  test("design service supports mode=align and mode=article with strict output sanitization", async () => {
    const ai: FakeService = async (_op, input) => {
      const { messages } = input as { messages: { role: string; content: string }[] };
      const sys = messages[0]?.content ?? "";
      if (sys.includes("同步对齐")) {
        return {
          text: JSON.stringify({
            flips: [
              { t: 0, page: 1 },
              { t: 15_000, page: 2 },
              { t: 10_000, page: 3 },
              { t: 25_000, page: 99 },
            ],
          }),
          cut: false,
        };
      }
      return {
        text: JSON.stringify({
          collapsed: [1, 99],
          sections: [
            {
              title: "核心架构",
              slide: 2,
              t: 15_000,
              paragraphs: [{ t: 15_000, text: "去除口头禅后的精排段落。" }],
              quote: "好的设计不靠文字提示。",
            },
          ],
        }),
        cut: false,
      };
    };
    const { api } = open({ services: { ai } });

    const alignRes = await api.design(
      buildAlignPayload(
        ["Cover", "Architecture"],
        [
          { t: 0, d: 3000, sp: "1", text: "Hello" },
          { t: 15_000, d: 3000, sp: "1", text: "Architecture overview" },
        ],
      ),
    );
    expect(parseAlignResult(alignRes)).toEqual([
      { t: 0, page: 1 },
      { t: 15_000, page: 2 },
    ]);

    const artRes = await api.design(
      buildArticlePayload(
        "InfoFi",
        "zh-Hans",
        [
          { k: 0, n: 1, t0: 0, t1: 15_000, idx: [0], again: false },
          { k: 1, n: 2, t0: 15_000, t1: 30_000, idx: [1], again: false },
        ],
        [
          { t: 0, d: 3000, sp: "1", text: "Hello", tr: "大家好", state: "ok" },
          { t: 15_000, d: 3000, sp: "1", text: "Architecture", tr: "架构", state: "ok" },
        ],
        ["Cover", "Architecture"],
      ),
    );
    const parsed = parseArticleResult(artRes);
    expect(parsed?.ai).toBe(true);
    expect(parsed?.collapsed).toEqual([1]);
    expect(parsed?.sections[0]?.title).toBe("核心架构");
    expect(parsed?.sections[0]?.quote).toBe("好的设计不靠文字提示。");
  });
});
