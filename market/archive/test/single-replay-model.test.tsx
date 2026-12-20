// @vitest-environment happy-dom

import { cell, classifyDocumentRole, DEFAULT_EDITION_LANGS, transcriptBytes, translationBytes, utf8 } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { blobRef } from "@pol/zu";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { BlockPage } from "../src/client/block.tsx";
import { TR_LANGS } from "../src/client/lib/flip.ts";
import { blockCodesOf, blockHrefOf, resolveBlockId } from "../src/client/lib/routes.ts";
import { cityBlocks, itemsOf } from "../src/client/lib/shelf.ts";
import { wallOf } from "../src/client/lib/wall.ts";
import { isSlidesFileBlock } from "../src/event-materials.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { orderedChannelBlocks, wallKindOf } from "../src/query.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const SPEAKER = "did:zu:speaker";
const COORD = "did:zu:coord";
const RESIDENT = "did:zu:resident";
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const EVENT_REF = `${HOST}~ev-emotions`;
const EVENT_ID = idOf(EVENT_REF);

let root: Root | null = null;
const t = appWords("archive");

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await applyLanguages(["zh-Hans"]);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

function seedBlob(device: ReturnType<typeof start>, bytes: Uint8Array, mime: string) {
  const ref = blobRef(bytes, mime);
  const cid = ref.ref.toString();
  device.files.set(cid, { bytes, type: mime, state: "sent" });
  return { cid, ref };
}

function mount(node: React.ReactNode): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(node));
  return box;
}

describe("Decision 0212 single Replay model, gap patches, Slides vs File classification, and Recap/Replay buttons", () => {
  test("DEFAULT_EDITION_LANGS defines all 14 default languages and TR_LANGS exposes them in Archive reading controls", () => {
    expect(DEFAULT_EDITION_LANGS).toEqual(["en", "zh-Hans", "zh-Hant", "th", "vi", "id", "ja", "ko", "ru", "es", "pt", "de", "fr", "hi"]);
    for (const code of DEFAULT_EDITION_LANGS) {
      expect(TR_LANGS).toContain(code);
    }
  });

  test.each(["回顾稿", "回顧稿", "整理稿"])("keeps %s PDFs out of Replay slides", (label) => {
    expect(classifyDocumentRole({ fileName: `活动${label}.pdf`, pages: 3, width: 1600, height: 900 })).toBe("file");
  });

  test("classifyDocumentRole distinguishes landscape Slides from portrait A4 summary Files and honors explicit docRole overrides", () => {
    expect(
      classifyDocumentRole({
        title: "Can Ignoring Your Emotions Shorten Your Life?",
        fileName: "4Seas_Emotions_41p.pdf",
        mime: "application/pdf",
        pages: 41,
        width: 1920,
        height: 1080,
      }),
    ).toBe("slides");

    expect(
      classifyDocumentRole({
        title: "Bolek Session Handout",
        fileName: "Bolek_9p.pdf",
        mime: "application/pdf",
        pages: 9,
        width: 595,
        height: 842,
      }),
    ).toBe("file");

    expect(
      classifyDocumentRole({
        title: "Session Summary",
        fileName: "session.pdf",
        mime: "application/pdf",
        pages: 12,
        width: 1600,
        height: 900,
      }),
    ).toBe("file");

    expect(
      classifyDocumentRole({
        title: "Portrait Deck Override",
        fileName: "vertical-deck.pdf",
        mime: "application/pdf",
        pages: 15,
        width: 595,
        height: 842,
        explicitRole: "slides",
      }),
    ).toBe("slides");
  });

  test("transcribed take projects as Replay, merges with attached arc/deck via supersededBy + URL aliasing, and merges lang='' gap patches", async () => {
    const device = start(archive, {
      me: COORD,
      city: CITY,
      residents: [HOST, SPEAKER, COORD, RESIDENT],
      now: NOW,
    });
    device.office("coordinator", [COORD]);
    device.seed(HOST, {
      type: "ev/event",
      key: "ev-emotions",
      to: CITY,
      at: NOW - 80_000_000,
      body: {
        title: "Can Ignoring Your Emotions Shorten Your Life?",
        about: "Longevity and emotional regulation",
        start: NOW - 14_400_000,
        end: NOW - 7_200_000,
        place: "Main Stage",
        tz: "UTC",
      },
    });
    device.seed(COORD, {
      type: "ev/review",
      key: EVENT_REF,
      to: CITY,
      at: NOW - 79_000_000,
      body: { ok: true },
    });

    const baseTrBytes = transcriptBytes({
      segs: [
        { t: 1_000, d: 4_000, sp: "1", text: "How many more years do women live than men?" },
        { t: 120_000, d: 5_000, sp: "1", text: "The Bavarian cloister study isolated biological sex from lifestyle." },
      ],
    });
    const baseTrFile = seedBlob(device, baseTrBytes, "application/json");

    const gapPatchBytes = translationBytes({
      lang: "",
      segs: [{ t: 55_000, text: "Across most countries the gap is four to six years." }],
    });
    const gapPatchFile = seedBlob(device, gapPatchBytes, "application/json");

    const takeRef = `${SPEAKER}~tk-bolek`;
    device.seed(SPEAKER, {
      type: "tape/take",
      key: "tk-bolek",
      to: CITY,
      at: NOW - 10_000_000,
      body: {
        event: EVENT_REF,
        title: "Recording · Emotions Talk",
        start: NOW - 14_000_000,
        end: NOW - 13_800_000,
        text: { file: baseTrFile.cid, size: baseTrBytes.byteLength, blob: baseTrFile.ref },
      },
    });
    device.seed(SPEAKER, {
      type: "arc/item",
      key: "tape-tk-bolek",
      to: CITY,
      at: NOW - 9_999_000,
      body: {
        kind: "audio",
        title: "Recording · Emotions Talk",
        event: EVENT_REF,
        creator: [{ name: "Bolek Kerous", roleName: "Presenter" }],
      },
    });
    device.seed(CITY, {
      type: "arc/tr",
      key: "bolek-gap",
      to: CITY,
      at: NOW - 9_998_000,
      body: {
        take: takeRef,
        lang: "",
        file: gapPatchFile.cid,
        size: gapPatchBytes.byteLength,
        blob: gapPatchFile.ref,
      },
    });

    const model = device.model<ArchiveModel>("archive");
    await device.settle();
    await model.loadTapes?.();
    await device.settle();

    const snapBeforeDeck = model.sources.archive.getSnapshot();
    const audioBlockId = idOf(`${SPEAKER}~tape-tk-bolek`);
    const audioBlock = snapBeforeDeck.blocks.get(audioBlockId);
    expect(audioBlock?.transcribed).toBe(true);
    expect(audioBlock && wallKindOf(audioBlock)).toBe("deck");
    expect(snapBeforeDeck.tapes.get(takeRef)?.segs.map((s) => s.t)).toEqual([1_000, 55_000, 120_000]);

    const oldCodes = blockCodesOf(snapBeforeDeck);
    const oldCode = oldCodes.get(audioBlockId) ?? "";
    expect(oldCode.length).toBeGreaterThanOrEqual(6);

    const pdfBytes = utf8("%PDF-1.7 fake slides");
    const pdfBlob = seedBlob(device, pdfBytes, "application/pdf");
    const coverBlob = seedBlob(device, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");

    device.seed(SPEAKER, {
      type: "arc/file",
      key: "file-slides-41",
      to: CITY,
      at: NOW - 9_500_000,
      body: {
        kind: "file",
        title: "Emotions Slides (41p)",
        event: EVENT_REF,
        pages: 41,
        file: { cid: pdfBlob.cid, type: "application/pdf", size: pdfBytes.byteLength, name: "slides-41.pdf", blob: pdfBlob.ref },
        cover: { cid: coverBlob.cid, type: "image/jpeg", size: 4, w: 1920, h: 1080, blob: coverBlob.ref },
      },
    });
    device.seed(SPEAKER, {
      type: "arc/file",
      key: "file-summary-9",
      to: CITY,
      at: NOW - 9_400_000,
      body: {
        kind: "file",
        title: "Emotions Handout",
        event: EVENT_REF,
        pages: 9,
        file: { cid: pdfBlob.cid, type: "application/pdf", size: pdfBytes.byteLength, name: "handout-9.pdf", blob: pdfBlob.ref },
        cover: { cid: coverBlob.cid, type: "image/jpeg", size: 4, w: 595, h: 842, blob: coverBlob.ref },
      },
    });
    device.seed(CITY, {
      type: "arc/deck",
      key: "deck-bolek",
      to: CITY,
      at: NOW - 9_000_000,
      body: {
        title: "Can Ignoring Your Emotions Shorten Your Life?",
        pages: 41,
        files: [{ cid: pdfBlob.cid, type: "application/pdf", size: pdfBytes.byteLength, name: "slides-41.pdf", blob: pdfBlob.ref }],
        take: takeRef,
        cover: { cid: coverBlob.cid, type: "image/jpeg", size: 4, w: 1920, h: 1080, blob: coverBlob.ref },
        event: EVENT_REF,
        from: [takeRef, `${SPEAKER}~file-slides-41`],
      },
    });

    await device.settle();
    const snap = model.sources.archive.getSnapshot();
    const deckId = idOf(`${CITY}~deck-bolek`);
    const slidesFileId = idOf(`${SPEAKER}~file-slides-41`);
    const summaryFileId = idOf(`${SPEAKER}~file-summary-9`);

    const mergedOldAudio = snap.blocks.get(audioBlockId);
    const canonicalDeck = snap.blocks.get(deckId);
    expect(mergedOldAudio?.supersededBy).toBe(deckId);
    expect(canonicalDeck?.creator?.[0]?.name).toBe("Bolek Kerous");

    const evChan = snap.chans.get(EVENT_ID);
    expect(evChan).toBeDefined();
    if (evChan) {
      const wallIds = wallOf(snap, evChan).map((c) => c.b.id);
      expect(wallIds).toContain(deckId);
      expect(wallIds).not.toContain(audioBlockId);
      expect(orderedChannelBlocks(snap, evChan).map((b) => b.id)).not.toContain(audioBlockId);
      expect(itemsOf(snap, evChan).map((b) => b.id)).not.toContain(audioBlockId);
    }
    expect(cityBlocks(snap, snap.here).map((b) => b.id)).not.toContain(audioBlockId);

    expect(resolveBlockId(snap, audioBlockId)).toBe(deckId);
    expect(resolveBlockId(snap, oldCode)).toBe(deckId);
    expect(blockHrefOf(snap, audioBlockId)).toBe(blockHrefOf(snap, deckId));

    const slidesBlock = snap.blocks.get(slidesFileId);
    const summaryBlock = snap.blocks.get(summaryFileId);
    expect(slidesBlock && isSlidesFileBlock(slidesBlock)).toBe(true);
    expect(summaryBlock && isSlidesFileBlock(summaryBlock)).toBe(false);

    const toggled = await model.commands.edit.run({
      kind: "b",
      id: summaryFileId,
      key: "docRole",
      value: "slides",
    });
    expect(toggled.ok).toBe(true);
    await device.settle();
    const afterToggle = model.sources.archive.getSnapshot().blocks.get(summaryFileId);
    expect(afterToggle?.docRole).toBe("slides");
    expect(afterToggle && isSlidesFileBlock(afterToggle)).toBe(true);

    device.dispose();
  });

  test("Replay renders Write Recap for coordinators (no Write a Summary), Recap renders symmetrical Watch Replay, and Slides renders Watch Replay + Mark as File", async () => {
    const device = start(archive, {
      me: COORD,
      city: CITY,
      residents: [HOST, SPEAKER, COORD],
      now: NOW,
    });
    device.office("coordinator", [COORD]);
    device.seed(HOST, {
      type: "ev/event",
      key: "ev-emotions",
      to: CITY,
      at: NOW - 80_000_000,
      body: {
        title: "Emotions & Longevity",
        about: "",
        start: NOW - 14_400_000,
        end: NOW - 7_200_000,
        place: "Hall",
        tz: "UTC",
      },
    });
    device.seed(COORD, {
      type: "ev/review",
      key: EVENT_REF,
      to: CITY,
      at: NOW - 79_000_000,
      body: { ok: true },
    });

    const trBytes = transcriptBytes({
      segs: [{ t: 1_000, d: 3_000, sp: "1", text: "Emotional suppression raises all-cause mortality risk." }],
    });
    const trBlob = seedBlob(device, trBytes, "application/json");
    const pdfBytes = utf8("%PDF-1.7 slides");
    const pdfBlob = seedBlob(device, pdfBytes, "application/pdf");
    const coverBlob = seedBlob(device, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");

    const takeRef = `${SPEAKER}~tk-1`;
    device.seed(SPEAKER, {
      type: "tape/take",
      key: "tk-1",
      to: CITY,
      at: NOW - 10_000_000,
      body: {
        event: EVENT_REF,
        title: "Emotions Talk",
        start: NOW - 14_000_000,
        end: NOW - 13_900_000,
        text: { file: trBlob.cid, size: trBytes.byteLength, blob: trBlob.ref },
      },
    });
    device.seed(SPEAKER, {
      type: "arc/file",
      key: "slides-1",
      to: CITY,
      at: NOW - 9_500_000,
      body: {
        kind: "file",
        title: "Emotions Slides",
        event: EVENT_REF,
        pages: 10,
        file: { cid: pdfBlob.cid, type: "application/pdf", size: pdfBytes.byteLength, name: "slides.pdf", blob: pdfBlob.ref },
        cover: { cid: coverBlob.cid, type: "image/jpeg", size: 4, w: 1920, h: 1080, blob: coverBlob.ref },
      },
    });
    device.seed(SPEAKER, {
      type: "arc/deck",
      key: "deck-1",
      to: CITY,
      at: NOW - 9_000_000,
      body: {
        title: "Emotions Replay",
        pages: 10,
        files: [{ cid: pdfBlob.cid, type: "application/pdf", size: pdfBytes.byteLength, name: "slides.pdf", blob: pdfBlob.ref }],
        take: takeRef,
        event: EVENT_REF,
        from: [takeRef, `${SPEAKER}~slides-1`],
      },
    });

    const model = device.model<ArchiveModel>("archive");
    await device.settle();
    await model.loadTapes?.();
    await device.settle();

    const kit = standardKit();
    const go = vi.fn();
    const edit = vi.fn(async () => undefined);
    const makeFace = (w: Archive) => ({
      ...kit,
      go,
      edit,
      comment: vi.fn(async () => undefined),
      mark: vi.fn(async () => undefined),
      fillCard: vi.fn(async () => undefined),
      loadTapes: vi.fn(async () => undefined),
      loadReports: vi.fn(async () => undefined),
      loadLinkCaches: vi.fn(async () => undefined),
      keys: () => () => undefined,
      missing: async () => false,
      openDeck: async () => ({
        kind: "pdf" as const,
        count: 10,
        ratio: () => 9 / 16,
        draw: () => undefined,
        text: async () => "Slide",
        cover: async () => null,
        close: () => undefined,
      }),
      openings: undefined,
      fileUrl: async () => ({ url: "blob:pdf", release: () => undefined }),
      saveFlips: vi.fn(async () => undefined),
      translateTake: vi.fn(async () => ({ done: 1, total: 1 })),
      transcribeTake: vi.fn(async () => undefined),
      compareTranscript: vi.fn(async () => ({ current: [], candidate: [] })),
      importTranscript: vi.fn(async () => undefined),
      design: vi.fn(async () => ({})),
      saveText: vi.fn(),
      saveRecording: vi.fn(async () => true),
      online: () => true,
      replace: vi.fn(),
      setPref: vi.fn(async () => undefined),
      setCredits: vi.fn(async () => undefined),
      articleLanguage: () => undefined,
      usePanelInfo: ((sel: (info: { search: string; move: number }) => unknown) =>
        sel({ search: "", move: 0 })) as Archive["read"] extends boolean ? never : never,
      useStore: hookOf(cell({ unsaid: {}, query: "", look: { view: "blocks", kind: "all" }, chanViews: {} })),
      actions: { setQuery: vi.fn(), setLook: vi.fn(), setChanView: vi.fn(), setUnsaid: vi.fn() },
      usePref: hookOf(cell({ space: "city" as const, tr: "" })),
      useTranslateProgress: hookOf(cell(new Map())),
      w,
    });

    const deckId = idOf(`${SPEAKER}~deck-1`);
    const slidesId = idOf(`${SPEAKER}~slides-1`);
    const snap1 = model.sources.archive.getSnapshot();

    const box1 = mount(
      <BlockPage
        w={snap1}
        id={deckId}
        inChan={EVENT_ID}
        layered={false}
        names={{ of: (d) => d }}
        back={vi.fn()}
        ask={vi.fn()}
        minutesOk={() => true}
        closed={false}
        face={makeFace(snap1) as unknown as Parameters<typeof BlockPage>[0]["face"]}
        toast={vi.fn()}
        useFile={() => "blob:mock"}
        t={t}
      />,
    );
    await act(async () => {});
    expect(box1.textContent).toContain("写回顾稿");
    expect(box1.textContent).not.toContain("生成纪要");
    const writeRecapBtn = [...box1.querySelectorAll("button")].find((b) => b.textContent?.includes("写回顾稿"));
    await act(async () => writeRecapBtn?.click());
    expect(go).toHaveBeenCalledWith(`/demos?event=${encodeURIComponent(EVENT_ID)}`);

    const msBytes = utf8(
      JSON.stringify({
        lang: "en",
        title: "Why Suppressed Emotions Age the Body",
        lead: "Evidence from the Bavarian cloister study.",
        sections: [
          {
            slide: 1,
            t: 1_000,
            title: "The Longevity Gap",
            paragraphs: [{ t: 1_000, text: "Emotional suppression predicts elevated cortisol." }],
          },
        ],
      }),
    );
    const msBlob = seedBlob(device, msBytes, "application/json");
    device.seed(COORD, {
      type: "arc/article",
      key: "recap-emotions:en",
      to: CITY,
      at: NOW - 8_000_000,
      body: {
        kind: "recap",
        work: "emotions-recap",
        title: "Why Suppressed Emotions Age the Body",
        event: EVENT_REF,
        from: [`${SPEAKER}~deck-1`],
        lang: "en",
        file: msBlob.cid,
        size: msBytes.byteLength,
        blob: msBlob.ref,
      },
    });
    await device.settle();
    await model.loadTapes?.();
    await device.settle();

    const snap2 = model.sources.archive.getSnapshot();
    const recapId = idOf("work:emotions-recap");
    const recapBlock = snap2.blocks.get(recapId);
    expect(recapBlock?.pairedReplayId).toBe(deckId);
    expect(snap2.blocks.get(deckId)?.pairedRecapId).toBe(recapId);

    const recapBox = mount(
      <BlockPage
        w={snap2}
        id={recapId}
        inChan={EVENT_ID}
        layered={false}
        names={{ of: (d) => d }}
        back={vi.fn()}
        ask={vi.fn()}
        closed={false}
        face={makeFace(snap2) as unknown as Parameters<typeof BlockPage>[0]["face"]}
        toast={vi.fn()}
        useFile={() => "blob:mock"}
        t={t}
      />,
    );
    await act(async () => {});
    const watchLink = [...recapBox.querySelectorAll<HTMLAnchorElement>("a.ar-dk-pill")].find((a) => a.textContent?.includes("看回放"));
    expect(watchLink).toBeDefined();
    expect(watchLink?.getAttribute("href")).toBe(blockHrefOf(snap2, deckId, EVENT_ID));

    const slidesBox = mount(
      <BlockPage
        w={snap2}
        id={slidesId}
        inChan={EVENT_ID}
        layered={false}
        names={{ of: (d) => d }}
        back={vi.fn()}
        ask={vi.fn()}
        closed={false}
        face={makeFace(snap2) as unknown as Parameters<typeof BlockPage>[0]["face"]}
        toast={vi.fn()}
        useFile={() => "blob:mock"}
        t={t}
      />,
    );
    await act(async () => {});
    expect(slidesBox.textContent).toContain("看回放");
    const markAsFileBtn = [...slidesBox.querySelectorAll("button")].find((b) => b.textContent?.trim() === "标为文件");
    expect(markAsFileBtn).toBeDefined();
    await act(async () => markAsFileBtn?.click());
    expect(edit).toHaveBeenCalledWith("b", slidesId, "docRole", "file");

    device.dispose();
  });
});
