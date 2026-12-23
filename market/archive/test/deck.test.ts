import { archiveMaterialsUnit, checkUnit, textMark, transcriptBytes, translationBytes, unwrapOutcome } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { applyLanguages, appWords } from "@pol/locale/words";
import { describe, expect, test } from "vitest";
import { sentenceBatches } from "../src/archive.ts";
import {
  buildAlignPayload,
  draftFlips,
  evenFlips,
  firstLang,
  formatDeckTranscriptText,
  joins,
  paragraphs,
  parseAlignResult,
  sections,
  trLines,
} from "../src/client/lib/flip.ts";
import { encodeWav16, prepareDeckAudioParts, splitWavBlob } from "../src/client/lib/tape.ts";
import { idOf, newerArticle } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, ArcTape } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";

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
  const api = driveArchive(device.model<ArchiveModel>("archive"));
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

  test.each([
    { reason: "another deck and file", turns: [{ deck: `${ALICE}~other`, src: "bafy-other" }], use: false },
    { reason: "another deck reusing the same file", turns: [{ deck: `${ALICE}~other`, src: "bafy-slides" }], use: false },
    { reason: "another file only", turns: [{ src: "bafy-other" }], use: false },
    { reason: "multiple unassigned groups", turns: [{}, {}], use: false },
    { reason: "one unassigned group", turns: [{}], use: true },
    { reason: "manual source", turns: [{ src: "hand" }], use: true },
    { reason: "live source", turns: [{ src: "live" }], use: true },
    { reason: "automatic source", turns: [{ src: "auto" }], use: true },
    { reason: "matching file only", turns: [{ src: "bafy-slides" }], use: true },
    { reason: "matching deck with a legacy file id", turns: [{ deck: `${ALICE}~slides`, src: "old-id" }], use: true },
  ])("legacy page turns in Archive and shared materials with $reason", async ({ turns, use }) => {
    const { device, read } = open();
    const event = `${HOST}~ev1`;
    const deckRef = `${ALICE}~slides`;
    const flips = [
      { t: 90_000, page: 1 },
      { t: 120_000, page: 2 },
    ];
    const end = 150_000;
    device.seed(ALICE, {
      type: "tape/take",
      key: "talk",
      to: CITY,
      at: NOW - 50_000,
      body: {
        event,
        title: "Talk",
        start: NOW - 86_400_000,
        end: NOW - 86_160_000,
        parts: [{ n: 0, file: "bafy-audio", size: 100, t0: 0, dur: 240_000, mime: "audio/webm", lv: "445566" }],
        turns: turns.map((source) => ({ ...source, flips, end })),
      },
    });
    device.seed(ALICE, {
      type: "arc/deck",
      key: "slides",
      to: CITY,
      at: NOW - 40_000,
      body: {
        event,
        title: "Slides",
        pages: 2,
        files: [{ cid: "bafy-slides", type: "application/pdf", size: 2048 }],
        take: `${ALICE}~talk`,
      },
    });
    const deck = (await read()).blocks.get(idOf(deckRef));
    const materials = checkUnit(archiveMaterialsUnit(CITY), await device.ctx.store.query({ to: CITY })).resolve(
      device.ctx.city.now(),
    ).archiveMaterials;
    const shared = materials.find((m) => m.ref === deckRef)?.deck;
    expect(deck?.dur).toBe(240_000);
    expect(shared).toBeDefined();
    expect.soft(deck?.flip?.flips).toEqual(use ? flips : undefined);
    expect.soft(deck?.flip?.end).toBe(use ? end : undefined);
    expect.soft(shared?.flips).toEqual(use ? flips : undefined);
    expect.soft(shared?.flipEnd).toBe(use ? end : undefined);
    device.dispose();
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

  test("prepareDeckAudioParts stream-splits >50 MB WAV recordings and addDeck ingests >16 MB PDF + multi-part WAV offline", async () => {
    const sampleRate = 16_000;
    const baseWav = encodeWav16([new Float32Array(sampleRate * 3)], sampleRate);
    const junkHeader = new Uint8Array([0x4a, 0x55, 0x4e, 0x4b, 0x04, 0x00, 0x00, 0x00, 1, 2, 3, 4]);
    const fmtAndData = baseWav.subarray(12);
    const riffWithJunk = new Uint8Array(12 + junkHeader.byteLength + fmtAndData.byteLength);
    riffWithJunk.set(baseWav.subarray(0, 12), 0);
    new DataView(riffWithJunk.buffer).setUint32(4, 4 + junkHeader.byteLength + fmtAndData.byteLength, true);
    riffWithJunk.set(junkHeader, 12);
    riffWithJunk.set(fmtAndData, 12 + junkHeader.byteLength);

    const smallSplit = await splitWavBlob(new Blob([riffWithJunk], { type: "audio/wav" }), 32_100);
    expect(smallSplit).not.toBeNull();
    expect(smallSplit?.length).toBe(3);
    expect(smallSplit?.map((p) => p.dur)).toEqual([1000, 1000, 1000]);

    const hugeDataBytes = 54 * 1024 * 1024;
    const hugeHeader = new Uint8Array(44);
    const hv = new DataView(hugeHeader.buffer);
    hugeHeader.set([0x52, 0x49, 0x46, 0x46], 0);
    hv.setUint32(4, 36 + hugeDataBytes, true);
    hugeHeader.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
    hv.setUint32(16, 16, true);
    hv.setUint16(20, 1, true);
    hv.setUint16(22, 1, true);
    hv.setUint32(24, 48_000, true);
    hv.setUint32(28, 96_000, true);
    hv.setUint16(32, 2, true);
    hv.setUint16(34, 16, true);
    hugeHeader.set([0x64, 0x61, 0x74, 0x61], 36);
    hv.setUint32(40, hugeDataBytes, true);

    const chunk18Mb = new Uint8Array(18 * 1024 * 1024);
    chunk18Mb[0] = 0x10;
    chunk18Mb[1] = 0x20;
    const hugeWavFile = new File([hugeHeader, chunk18Mb, chunk18Mb, chunk18Mb], "Full recording.wav", { type: "audio/wav" });
    expect(hugeWavFile.size).toBe(44 + hugeDataBytes);

    const audioParts = await prepareDeckAudioParts(hugeWavFile, 50 * 1024 * 1024);
    expect(audioParts.length).toBe(3);
    for (const part of audioParts) {
      expect(part.mime).toBe("audio/wav");
      expect(part.bytes.byteLength).toBeLessThanOrEqual(20 * 1024 * 1024);
      expect(String.fromCharCode(...part.bytes.subarray(0, 4))).toBe("RIFF");
      expect(String.fromCharCode(...part.bytes.subarray(8, 12))).toBe("WAVE");
    }

    const largePdf = new Uint8Array(17 * 1024 * 1024);
    largePdf.set(PDF, 0);

    const { api, read } = open({ me: ALICE, offline: true });
    await read();
    const deckId = await api.addDeck(EVENT, {
      title: "The Sleep Stack Food, Timing and Supplements",
      bytes: largePdf,
      type: "application/pdf",
      name: "The Sleep Stack.pdf",
      pages: 24,
      audioParts,
    });

    const w = await read();
    const created = w.blocks.get(deckId);
    expect(created?.kind).toBe("deck");
    expect(created?.files?.[0]?.size).toBe(largePdf.byteLength);
    const tape = created?.take ? w.tapes.get(created.take) : undefined;
    expect(tape?.parts).toHaveLength(3);
    expect(tape?.parts.map((p) => p.n)).toEqual([0, 1, 2]);
    expect((tape?.parts[1]?.t0 ?? 0) > 0).toBe(true);
    expect(tape?.parts[2]?.t0).toBe((tape?.parts[0]?.dur ?? 0) + (tape?.parts[1]?.dur ?? 0));

    const overNonWav = new File([chunk18Mb, chunk18Mb, chunk18Mb], "oversized.bin", { type: "audio/mpeg" });
    await expect(prepareDeckAudioParts(overNonWav, 50 * 1024 * 1024)).rejects.toThrow("Audio file is invalid or exceeds the 200 MB limit.");
  });

  test("translateTake translates transcript via svc.ai and persists arc/tr overlay into ArcTape.langs", async () => {
    const asked: string[] = [];
    const ai: FakeService = async (_op, input) => {
      asked.push((input as { messages: { content: string }[] }).messages[0]?.content ?? "");
      return {
        text: JSON.stringify({
          segs: [
            { t: 0, text: "预测市场是社区的认知引擎。" },
            { t: 10_000, text: "每一页幻灯片都与完整逐字稿同步。" },
          ],
        }),
        cut: false,
      };
    };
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
    expect(asked[0]).toContain("先整句翻译，再把整句译文按原文的切分位置分到这几条里");
    expect(progress[0]).toEqual([0, 2]);
    expect(progress.at(-1)).toEqual([2, 2]);

    const w = await read();
    const tp = w.tapes.get(takeRef);
    expect(tp?.langs.get("zh-Hans")?.get(0)?.text).toBe("预测市场是社区的认知引擎。");
    expect(tp?.langs.get("zh-Hans")?.get(10_000)?.text).toBe("每一页幻灯片都与完整逐字稿同步。");
  });

  test("a V0.2 translation, kept under zh with fingerprints, reads as current Simplified Chinese and only a changed sentence is offered", async () => {
    const asked: number[] = [];
    const ai: FakeService = async (_op, input) => {
      const ts = [...JSON.stringify(input).matchAll(/\[(\d+)\] /g)].map((m) => Number(m[1]));
      asked.push(...ts);
      return { text: JSON.stringify({ segs: ts.map((t) => ({ t, text: `新译 ${t}` })) }), cut: false };
    };
    const { device, api, read } = open({ services: { ai } });
    const segs = [
      { t: 0, d: 2000, sp: "1", text: "Welcome to the market." },
      { t: 3000, d: 2000, sp: "1", text: "Prices carry information." },
      { t: 6000, d: 2000, sp: "1", text: "This sentence was corrected." },
    ];
    const text = transcriptBytes({ segs });
    const keptText = await device.ctx.files.put(text, "application/json");
    const zh = translationBytes({
      lang: "zh",
      segs: [
        { t: 0, text: "欢迎来到市场。", of: textMark("Welcome to the market.") },
        { t: 3000, text: "价格承载信息。", of: textMark("Prices carry information.") },
        { t: 6000, text: "这句话说错了。", of: textMark("This sentence was wrong.") },
      ],
    });
    const keptZh = await device.ctx.files.put(zh, "application/json");
    const takeRef = `${ALICE}~take-v02`;
    device.seed(ALICE, {
      type: "tape/take",
      key: "take-v02",
      to: CITY,
      at: NOW - 30_000,
      body: {
        event: `${HOST}~ev1`,
        title: "Opening",
        start: NOW - 86_400_000,
        end: NOW - 85_900_000,
        text: { file: keptText.cid, size: text.length, blob: keptText.ref },
        translations: [{ lang: "zh", file: keptZh.cid, size: zh.length, blob: keptZh.ref }],
      },
    });
    await read();
    await api.loadTapes?.([takeRef]);
    const tp = (await read()).tapes.get(takeRef);
    if (!tp) throw new Error("expected the take");
    expect([...tp.langs.keys()]).toEqual(["zh-Hans"]);
    expect(trLines(tp, "zh-Hans").map((x) => [x.state, x.tr])).toEqual([
      ["ok", "欢迎来到市场。"],
      ["ok", "价格承载信息。"],
      ["none", ""],
    ]);

    const res = await api.translateTake?.(takeRef, "zh-Hans");
    expect(res).toEqual({ done: 1, total: 1 });
    expect(asked).toEqual([6000]);
    const after = (await read()).tapes.get(takeRef);
    expect(trLines(after ?? tp, "zh-Hans").map((x) => x.tr)).toEqual(["欢迎来到市场。", "价格承载信息。", "新译 6000"]);
  });

  test("a translation stopped half way keeps the lines it finished, and the next run translates only the rest", async () => {
    const asked: number[][] = [];
    let seenAtFifth = -1;
    const { device, api, read } = open({
      services: {
        ai: async (_op, input) => {
          const ts = [...JSON.stringify(input).matchAll(/\[(\d+)\] /g)].map((m) => Number(m[1]));
          asked.push(ts);
          if (asked.length === 5) seenAtFifth = api.sources.archive.getSnapshot().tapes.get(takeRef)?.langs.get("de")?.size ?? 0;
          return { text: JSON.stringify({ segs: ts.map((t) => ({ t, text: `Zeile ${t}` })) }), cut: false };
        },
      },
    });
    const segs = Array.from({ length: 150 }, (_, i) => ({ t: i * 1000, d: 900, sp: "1", text: `Sentence number ${i}.` }));
    const text = transcriptBytes({ segs });
    const kept = await device.ctx.files.put(text, "application/json");
    const takeRef = `${ALICE}~take-long`;
    device.seed(ALICE, {
      type: "tape/take",
      key: "take-long",
      to: CITY,
      at: NOW - 30_000,
      body: {
        event: `${HOST}~ev1`,
        title: "Long talk",
        start: NOW - 86_400_000,
        end: NOW - 85_000_000,
        text: { file: kept.cid, size: text.length, blob: kept.ref },
      },
    });
    await read();
    await api.loadTapes?.([takeRef]);

    const stop = new AbortController();
    const first = await api.translateTake?.(
      takeRef,
      "de",
      (done) => {
        if (done >= 120) stop.abort();
      },
      stop.signal,
    );
    expect(first).toEqual({ done: 120, total: 150 });
    expect(seenAtFifth).toBe(96);
    const tp = (await read()).tapes.get(takeRef);
    if (!tp) throw new Error("expected the take");
    const lines = trLines(tp, "de");
    expect(lines.filter((x) => x.state === "ok")).toHaveLength(120);
    expect(lines[119]?.tr).toBe("Zeile 119000");
    expect(lines[120]?.state).toBe("none");

    asked.length = 0;
    const second = await api.translateTake?.(takeRef, "de");
    expect(second).toEqual({ done: 30, total: 30 });
    expect(asked.flat()).toEqual(segs.slice(120).map((x) => x.t));
    const done = (await read()).tapes.get(takeRef);
    expect(trLines(done ?? tp, "de").every((x) => x.state === "ok")).toBe(true);
  });

  test("a translation whose request fails keeps the lines translated before it", async () => {
    let calls = 0;
    const { device, api, read } = open({
      services: {
        ai: async (_op, input) => {
          calls += 1;
          if (calls === 3) throw new Error("the AI is busy");
          const ts = [...JSON.stringify(input).matchAll(/\[(\d+)\] /g)].map((m) => Number(m[1]));
          return { text: JSON.stringify({ segs: ts.map((t) => ({ t, text: `行 ${t}` })) }), cut: false };
        },
      },
    });
    const segs = Array.from({ length: 80 }, (_, i) => ({ t: i * 1000, d: 900, sp: "1", text: `Line ${i}.` }));
    const text = transcriptBytes({ segs });
    const kept = await device.ctx.files.put(text, "application/json");
    const takeRef = `${ALICE}~take-fail`;
    device.seed(ALICE, {
      type: "tape/take",
      key: "take-fail",
      to: CITY,
      at: NOW - 30_000,
      body: { event: `${HOST}~ev1`, title: "Fails", start: NOW - 86_400_000, text: { file: kept.cid, size: text.length, blob: kept.ref } },
    });
    await read();
    await api.loadTapes?.([takeRef]);
    await expect(api.translateTake?.(takeRef, "ja")).rejects.toThrow();
    const tp = (await read()).tapes.get(takeRef);
    expect(tp ? trLines(tp, "ja").filter((x) => x.state === "ok").length : 0).toBe(48);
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
            [15_000, { text: "现在看第二层的策展架构。", of: textMark(segs[2]?.text ?? "") }],
          ]),
        ],
      ]),
      tr: "",
      trText: [],
    };
    const projected = trLines(mockTape, "zh-Hans");
    expect(projected.map((x) => x.state)).toEqual(["ok", "none", "ok"]);
    expect(projected[1]?.tr).toBe("");

    await applyLanguages(["zh-Hans"]);
    const exported = formatDeckTranscriptText(mockTape, grouped.secs, projected, "InfoFi Talk", "zh-Hans", appWords("archive"));
    expect(exported).toContain("=== 第 1 页 (0:00–0:03) ===");
    expect(exported).toContain("欢迎来到清迈");
  });

  test("design service aligns page turns", async () => {
    const asked: string[] = [];
    const ai: FakeService = async (_op, input) => {
      const { messages } = input as { messages: { role: string; content: string }[] };
      const sys = messages[0]?.content ?? "";
      asked.push(`${sys}\n${messages[1]?.content ?? ""}`);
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
          collapsed: [1],
          sections: [{ title: "核心架构", slide: 2, t: 15_000, paragraphs: [{ t: 15_000, text: "这是架构。" }], quote: "金句" }],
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
  });

  test("a member keeps the first edited transcript, the city's own replaces it, and one without a title never does", async () => {
    const { device, api, read } = open({ me: ALICE });
    device.seed(HOST, {
      type: "arc/deck",
      key: "d9",
      to: CITY,
      at: NOW - 40_000,
      body: {
        title: "Talk",
        pages: 2,
        files: [{ cid: "bafy-pdf9", type: "application/pdf", size: 10, name: "t.pdf" }],
        event: `${HOST}~ev1`,
      },
    });
    let w = await read();
    const deck = [...w.blocks.values()].find((b) => b.kind === "deck");
    if (!deck) throw new Error("expected deck block");
    expect(deck.may.flip).toBe(false);
    const draft = (text: string) => `# A clear title\n\nWhat the talk is about.\n\n## First point #1\n\n${text}\n`;
    const kept = (lang = "") => {
      const recapId = w.blocks.get(deck.id)?.pairedRecapId;
      return recapId ? w.blocks.get(recapId)?.articles?.get(lang) : undefined;
    };

    await expect(api.saveArticle?.(deck.id, "", "No title, no chapters.")).rejects.toThrow();
    await expect(api.saveArticle?.(deck.id, "", "# T\n\nLead.\n\n## Chapter #9\n\nBody.")).rejects.toThrow();
    await api.saveArticle?.(deck.id, "", draft("**First** edit."));
    w = await read();
    expect(kept()).toMatchObject({ title: "A clear title", lead: "What the talk is about." });
    expect(kept()?.sections[0]).toMatchObject({
      title: "First point",
      slide: 1,
      paragraphs: [{ t: 0, text: "First edit.", marks: [[0, 5]] }],
    });
    await expect(api.saveArticle?.(deck.id, "", draft("Mine instead."))).rejects.toThrow();
    await api.saveArticle?.(deck.id, "zh", draft("中文整理稿。"));
    w = await read();
    expect(kept("zh-Hans")?.sections[0]?.paragraphs[0]?.text).toBe("中文整理稿。");

    const first = device.records("arc/article")[0]?.body;
    const second = device.records("arc/article")[1]?.body;
    if (!first || !second) throw new Error("expected Alice's records");
    device.as(COORD);
    await api.saveArticle?.(deck.id, "", draft("Edited again."));
    device.seed(VISITOR, { type: "arc/article", key: "x", to: CITY, at: NOW + 1000, body: first });
    device.seed(ALICE, { type: "arc/article", key: "y", to: CITY, at: NOW + 2000, body: first });
    w = await read();
    expect(kept()?.sections[0]?.paragraphs[0]?.text).toBe("Edited again.");

    device.seed(CITY, { type: "arc/article", key: "z", to: CITY, at: NOW + 3000, body: { ...second, lang: "" } });
    w = await read();
    expect(kept()?.sections[0]?.paragraphs[0]?.text).toBe("中文整理稿。");
  });

  test("an article stored before titles existed never replaces an edited transcript", () => {
    const old = { sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "As said." }] }] };
    const edited = { title: "T", sections: [{ slide: 1, t: 0, title: "C", paragraphs: [{ t: 0, text: "Edited." }] }] };
    expect(newerArticle(undefined, old)).toBe(old);
    expect(newerArticle(old, edited)).toBe(edited);
    expect(newerArticle(edited, old)).toBe(edited);
  });
});

test("a transcript opens on an available language even after a legacy preference for the raw transcript", () => {
  const kept = new Map([
    ["zh-Hans", 1],
    ["en", 1],
  ]);
  expect(firstLang(kept, "", "zh-Hans")).toBe("zh-Hans");
  expect(firstLang(kept, "en", "zh-Hans")).toBe("en");
  expect(firstLang(kept, "zh", "en")).toBe("zh-Hans");
  expect(firstLang(kept, "fr", "zh-Hans")).toBe("zh-Hans");
  expect(firstLang(kept, undefined, "zh")).toBe("zh-Hans");
  expect(firstLang(kept, undefined, "fr")).toBe("en");
  expect(firstLang(new Set(["ja", "th"]), "", "de")).toBe("ja");
  expect(firstLang(new Set(["en", "zh-Hant"]), undefined, "zh-Hant-HK")).toBe("zh-Hant");
  expect(firstLang(new Set(["en", "zh-Hans"]), undefined, "zh-Hant")).toBe("zh-Hans");
  expect(firstLang(new Map(), undefined, "zh-Hans")).toBe("");
});

test("translation batches end where a sentence ends, so a sentence split by speech recognition is translated whole", () => {
  const lines = ["We split the", "decentral", "ized version.", "And the US", "version is", "next.", "Then"].map((text, i) => ({
    t: i,
    text,
  }));
  expect(sentenceBatches(lines, 2, 40).map((b) => b.map((x) => x.text))).toEqual([
    ["We split the", "decentral", "ized version."],
    ["And the US", "version is", "next."],
    ["Then"],
  ]);
  expect(sentenceBatches(lines, 2, 2).map((b) => b.length)).toEqual([2, 2, 2, 1]);
  expect(sentenceBatches([{ text: "我们先讲这个。" }, { text: "然后" }, { text: "再讲那个」" }], 1, 40)).toHaveLength(2);
});

test("sections keeps pre-first-flip speech and trailing auto-aligned speech visible", () => {
  const segs = [
    { t: 0, d: 2000, sp: "1", text: "Opening welcome before slide one." },
    { t: 10_000, d: 3000, sp: "1", text: "Slide one content." },
    { t: 65_000, d: 4000, sp: "1", text: "Closing remarks past flip end." },
  ];
  const grouped = sections(segs, { flips: [{ t: 10_000, page: 1 }], end: 60_000, src: "auto" }, 2);
  expect(grouped.secs.map((s) => [s.n, s.idx])).toEqual([
    [0, [0]],
    [1, [1, 2]],
  ]);
});

test("draftFlips and buildAlignPayload align English slides to Chinese speech using tape translations", () => {
  const segs = [
    { t: 0, d: 4000, sp: "1", text: "大家好，今天我们讨论体态与脊柱生物力学。" },
    { t: 30_000, d: 4000, sp: "1", text: "接下来我们看办公室人体工学与坐姿调整。" },
  ];
  const langs: ArcTape["langs"] = new Map([
    [
      "en",
      new Map([
        [0, { text: "Hello everyone, today we discuss posture and spine biomechanics.", of: segs[0]?.text ?? "" }],
        [30_000, { text: "Next we examine office ergonomics and seated alignment.", of: segs[1]?.text ?? "" }],
      ]),
    ],
  ]);
  const slides = ["Posture and Spine Biomechanics", "Office Ergonomics Seated Alignment"];
  const aligned = draftFlips(slides, segs, { langs });
  expect(aligned?.flips).toEqual([
    { t: 0, page: 1 },
    { t: 30_000, page: 2 },
  ]);
  const payload = buildAlignPayload(slides, segs, { langs });
  expect(payload.segs[0]?.text).toContain("posture and spine biomechanics");
  expect(payload.segs[1]?.text).toContain("office ergonomics");
});

describe("first-class Replay, standalone Recap, and standalone Article folding and commands", () => {
  test("splits legacy deck-bound arc/article into pure Replay + paired standalone Recap, and folds slide-less Recap and Article", async () => {
    const { device, read } = open();
    const evRef = `${HOST}~ev1`;
    const takeRef = `${ALICE}~t1`;
    const deckRef = `${ALICE}~d1`;
    device.seed(ALICE, {
      type: "tape/take",
      key: "t1",
      to: CITY,
      at: NOW - 60_000,
      body: {
        event: evRef,
        title: "The Future Is Tradable",
        start: NOW - 86_400_000,
        end: NOW - 85_000_000,
        parts: [{ n: 0, file: "bafy-a1", size: 100, t0: 0, dur: 120_000, mime: "audio/webm", lv: "445566" }],
      },
    });
    device.seed(ALICE, {
      type: "arc/deck",
      key: "d1",
      to: CITY,
      at: NOW - 50_000,
      body: {
        event: evRef,
        title: "InfoFi Replay",
        pages: 2,
        files: [{ cid: "bafy-pdf1", type: "application/pdf", size: 2048, name: "infofi.pdf" }],
        take: takeRef,
        creator: [{ name: "Vitalik", roleName: "Speaker" }],
      },
    });
    device.seed(CITY, {
      type: "arc/article",
      key: "d1-en",
      to: CITY,
      at: NOW - 40_000,
      body: {
        deck: deckRef,
        lang: "en",
        title: "InfoFi Recap",
        file: "bafy-art-d1",
        size: 512,
        creator: [{ name: "Zu Agent", roleName: "Compiler" }],
      },
    });
    device.seed(CITY, {
      type: "arc/article",
      key: "fireside-en",
      to: CITY,
      at: NOW - 30_000,
      body: {
        work: `${CITY}~fireside`,
        event: evRef,
        lang: "en",
        title: "Slide-less Fireside Recap",
        file: "bafy-art-fireside",
        size: 512,
        creator: [
          { name: "Dr. Lin", roleName: "Speaker" },
          { name: "Zu Agent", roleName: "Compiler" },
        ],
      },
    });
    device.seed(ALICE, {
      type: "arc/article",
      key: "essay-en",
      to: CITY,
      at: NOW - 20_000,
      body: {
        work: `${ALICE}~essay`,
        kind: "article",
        lang: "en",
        title: "Civic Governance Essay",
        file: "bafy-art-essay",
        size: 512,
        creator: [{ name: "Alice", roleName: "Author" }],
      },
    });

    const w = await read();
    const replay = w.blocks.get(idOf(deckRef));
    const pairedRecap = w.blocks.get(idOf(`deck:${deckRef}`));
    const slideLessRecap = w.blocks.get(idOf(`work:${CITY}~fireside`));
    const essay = w.blocks.get(idOf(`work:${ALICE}~essay`));

    expect(replay?.kind).toBe("deck");
    expect(replay?.pairedRecapId).toBe(pairedRecap?.id);
    expect(pairedRecap?.kind).toBe("recap");
    expect(pairedRecap?.deckRef).toBe(deckRef);
    expect(pairedRecap?.event).toBe(EVENT);
    expect(pairedRecap?.creator).toEqual([
      { name: "Vitalik", roleName: "Speaker" },
      { name: "Zu Agent", roleName: "Editor" },
    ]);

    expect(slideLessRecap?.kind).toBe("recap");
    expect(slideLessRecap?.event).toBe(EVENT);
    expect(slideLessRecap?.files).toBeUndefined();
    expect(slideLessRecap?.creator).toEqual([
      { name: "Dr. Lin", roleName: "Speaker" },
      { name: "Zu Agent", roleName: "Editor" },
    ]);

    expect(essay?.kind).toBe("article");
    expect(essay?.event).toBeUndefined();
    expect(essay?.creator).toEqual([{ name: "Alice", roleName: "Author" }]);
  });

  test("createReplay pairs existing Slides and Audio into arc/deck without creating arc/article, while keeping composeArticle alias", async () => {
    const { device, api, read } = open();
    const evRef = `${HOST}~ev1`;
    const takeRef = `${ALICE}~t-pair`;
    device.seed(ALICE, {
      type: "tape/take",
      key: "t-pair",
      to: CITY,
      at: NOW - 50_000,
      body: {
        event: evRef,
        title: "Keynote Audio",
        start: NOW - 86_400_000,
        end: NOW - 85_000_000,
        parts: [{ n: 0, file: "bafy-a9", size: 200, t0: 0, dur: 90_000, mime: "audio/mpeg", lv: "445566" }],
      },
    });
    const slideId = await api.addItem(EVENT, {
      kind: "file",
      title: "Keynote Slides",
      bytes: PDF,
      type: "application/pdf",
      name: "keynote.pdf",
      pages: 4,
    });
    await read();

    const outcome = await unwrapOutcome(
      api.commands.createReplay.run({
        channel: EVENT,
        slides: slideId,
        recording: takeRef,
        title: "Keynote Replay",
      }),
    );
    expect(outcome.created).toBe(true);
    expect(device.records("arc/article")).toHaveLength(0);

    const aliasOutcome = await unwrapOutcome(
      api.commands.composeArticle.run({
        channel: EVENT,
        slides: slideId,
        recording: takeRef,
        title: "Keynote Replay",
      }),
    );
    expect(aliasOutcome.id).toBe(outcome.id);
    expect(aliasOutcome.created).toBe(false);
    expect(aliasOutcome.articleCreated).toBe(false);
  });
});
