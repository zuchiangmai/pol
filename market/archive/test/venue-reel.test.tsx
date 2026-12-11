// @vitest-environment happy-dom

import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { blobRef, Cid, type ValueMap } from "@pol/zu";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ArchivePage } from "../src/client/page.tsx";
import type { ArchiveProps } from "../src/client/store.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { archiveUnit } from "../src/units.ts";
import { driveArchive } from "./cmd-driver.ts";
import { faceOf, kit, settle as settleUi } from "./screens/draw.tsx";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const COORD = "did:zu:coord";
const CURATOR = "did:zu:curator";
const STRANGER = "did:zu:stranger";
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);

const oggChunks = [new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 1]), new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2])];
const makeOggPart = (n: number, t0: number, dur: number, lv: string) => {
  const bytes = oggChunks[n % oggChunks.length] as Uint8Array;
  const blob = blobRef(bytes, "audio/ogg");
  return {
    n,
    file: String(blob.ref),
    size: bytes.byteLength,
    t0,
    dur,
    mime: "audio/ogg",
    lv,
    blob,
  };
};

beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  await applyLanguages(["en"]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("archiveUnit decodes tape/reel and space/item records order-invariantly", () => {
  const cidOf = (n: number) => Cid.parse(`bafyrei${"b".repeat(50)}${String.fromCharCode(97 + n)}a`);
  const rec = (n: number, type: string, key: string, body: ValueMap) => {
    const cid = cidOf(n);
    return {
      cid,
      header: {
        $type: "record" as const,
        v: 1 as const,
        by: COORD,
        to: CITY,
        type,
        key,
        at: 10_000 + n,
        prev: [],
        body: cid,
        pub: "",
        sig: new Uint8Array(),
      },
      body,
    };
  };
  const res = checkUnit(archiveUnit(CITY), [
    rec(1, "space/item", "hall", { name: "Main Hall", rule: "open" }),
    rec(2, "tape/reel", "reel-1", {
      space: `${COORD}~hall`,
      start: 1000,
      end: 61_000,
      state: "recording",
      mime: "audio/ogg",
      parts: [
        {
          n: 0,
          file: "bafkreip0",
          size: 512,
          t0: 0,
          dur: 60_000,
          mime: "audio/ogg",
          lv: "357",
        },
      ],
      spoken: ["en", "zh"],
      shown: ["en", "zh-Hans"],
      terms: ["Zuzalu"],
    }),
  ]);
  expect(res.spaces).toHaveLength(1);
  expect(res.reels).toHaveLength(1);
  expect(res.reels[0]?.body.terms).toEqual(["Zuzalu"]);
});

test("authorized tape/reel folds immediately into Archive while recording and sealed, links provenance, and respects curator arc/hide", async () => {
  const device = start(archive, {
    me: ADA,
    residents: [HOST, ADA, COORD, CURATOR],
    now: NOW,
  });
  device.office("coordinator", [COORD]);
  device.office("curator", [CURATOR]);

  device.seed(COORD, {
    type: "space/item",
    key: "main-hall",
    to: CITY,
    at: NOW - 90_000,
    body: { name: "Main Hall", rule: "open" },
  });
  const eventRef = `${HOST}~ev-keynote`;
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-keynote",
    to: CITY,
    at: NOW - 85_000,
    body: {
      title: "City Memory Keynote",
      start: NOW - 3_600_000,
      end: NOW - 1_800_000,
      place: "Main Hall",
      about: "",
    },
  });
  device.seed(COORD, {
    type: "ev/review",
    key: eventRef,
    to: CITY,
    at: NOW - 84_000,
    body: { ok: true },
  });

  const part0 = makeOggPart(0, 0, 180_000, "2468");
  const part1 = makeOggPart(1, 180_000, 120_000, "3579");

  device.seed(COORD, {
    type: "tape/reel",
    key: "reel-session-1",
    to: CITY,
    at: NOW - 50_000,
    body: {
      space: `${COORD}~main-hall`,
      start: NOW - 3_500_000,
      end: NOW - 3_320_000,
      state: "recording",
      mime: "audio/ogg",
      parts: [part0],
      spoken: ["en", "zh"],
      shown: ["en", "zh", "th"],
      terms: ["Zuzalu", "Cordis"],
    },
  });

  device.seed(ADA, {
    type: "tape/reel",
    key: "reel-unauth-resident",
    to: CITY,
    at: NOW - 49_000,
    body: {
      space: `${COORD}~main-hall`,
      spaceName: "Main Hall",
      start: NOW - 3_500_000,
      end: NOW - 3_400_000,
      state: "sealed",
      mime: "audio/ogg",
      parts: [part0],
    },
  });
  device.seed(STRANGER, {
    type: "tape/reel",
    key: "reel-unauth-stranger",
    to: CITY,
    at: NOW - 48_000,
    body: {
      space: `${COORD}~main-hall`,
      spaceName: "Main Hall",
      start: NOW - 3_500_000,
      end: NOW - 3_400_000,
      state: "sealed",
      mime: "audio/ogg",
      parts: [part0],
    },
  });

  const model = device.model<ArchiveModel>("archive");
  const api = driveArchive(model);
  const readWorld = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };

  const liveWorld = await readWorld();
  const reelRef = `${COORD}~reel-session-1`;
  const reelSynthRef = `${COORD}~reel-reel-session-1`;
  const reelBlockId = idOf(reelSynthRef);

  const liveBlock = liveWorld.blocks.get(reelBlockId);
  expect(liveBlock).toBeDefined();
  expect(liveBlock?.kind).toBe("audio");
  expect(liveBlock?.title).toBe("Main Hall · Venue Recording");
  expect(liveBlock?.reel?.state).toBe("recording");
  expect(liveBlock?.reel?.spaceName).toBe("Main Hall");
  expect(liveBlock?.dur).toBe(180_000);
  expect(liveBlock?.may.see).toBe(true);

  const liveTape = liveWorld.tapes.get(reelSynthRef);
  expect(liveTape?.parts).toHaveLength(1);
  expect(liveTape?.dur).toBe(180_000);
  expect(liveWorld.blocks.has(idOf(`${ADA}~reel-reel-unauth-resident`))).toBe(false);
  expect(liveWorld.blocks.has(idOf(`${STRANGER}~reel-reel-unauth-stranger`))).toBe(false);

  device.seed(COORD, {
    type: "tape/reel",
    key: "reel-session-1",
    to: CITY,
    at: NOW - 30_000,
    body: {
      space: `${COORD}~main-hall`,
      spaceName: "Main Hall",
      start: NOW - 3_500_000,
      end: NOW - 3_200_000,
      state: "sealed",
      mime: "audio/ogg",
      parts: [part0, part1],
      spoken: ["en", "zh"],
      shown: ["en", "zh", "th"],
      terms: ["Zuzalu", "Cordis"],
    },
  });

  const takeKey = "venue-take-win1";
  const noteKey = "venue-note-win1";
  const deckKey = "venue-deck-win1";
  device.seed(CITY, {
    type: "tape/take",
    key: takeKey,
    to: CITY,
    at: NOW - 25_000,
    body: {
      event: eventRef,
      title: "City Memory Keynote",
      start: NOW - 3_500_000,
      end: NOW - 3_200_000,
      mime: "audio/ogg",
      parts: [part0, part1],
    },
  });
  device.seed(CITY, {
    type: "arc/item",
    key: noteKey,
    to: CITY,
    at: NOW - 24_000,
    body: {
      kind: "note",
      title: "City Memory Keynote",
      text: "# City Memory Keynote\n\nSummary body.",
      event: eventRef,
      tags: ["Recording"],
      from: [`${CITY}~${takeKey}`, reelRef],
    },
  });
  device.seed(CITY, {
    type: "arc/deck",
    key: deckKey,
    to: CITY,
    at: NOW - 23_000,
    body: {
      title: "City Memory Keynote",
      pages: 1,
      files: [{ cid: "bafkreislide1", type: "image/jpeg", size: 1024 }],
      take: `${CITY}~${takeKey}`,
      event: eventRef,
      from: [`${CITY}~${takeKey}`, reelRef],
    },
  });

  const sealedWorld = await readWorld();
  const sealedReelBlock = sealedWorld.blocks.get(reelBlockId);
  expect(sealedReelBlock?.reel?.state).toBe("sealed");
  expect(sealedReelBlock?.dur).toBe(300_000);
  expect(sealedWorld.tapes.get(reelSynthRef)?.parts).toHaveLength(2);

  const derivedTakeBlockId = idOf(`${CITY}~tape-${takeKey}`);
  const derivedNoteBlock = sealedWorld.blocks.get(idOf(`${CITY}~${noteKey}`));
  const derivedDeckBlock = sealedWorld.blocks.get(idOf(`${CITY}~${deckKey}`));
  expect(derivedTakeBlockId).not.toBe(reelBlockId);
  expect(derivedNoteBlock?.from).toEqual([derivedTakeBlockId, reelBlockId]);
  expect(derivedDeckBlock?.from).toEqual([derivedTakeBlockId, reelBlockId]);

  vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3, 4]).buffer, { status: 200 }));
  vi.stubGlobal(
    "AudioContext",
    class {
      async decodeAudioData() {
        return {
          numberOfChannels: 1,
          sampleRate: 16_000,
          getChannelData: () => new Float32Array([0, 0.25, -0.25, 0]),
        };
      }
      async close() {}
    },
  );
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:webaudio-wav-fallback");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const baseProps: ArchiveProps = {
    ...kit(),
    ...faceOf({}),
    useArchive: hookOf(model.sources.archive),
    sub: `b/${reelBlockId}`,
    t: appWords("archive"),
  };
  await act(async () => root.render(createElement(ArchivePage, baseProps)));
  await settleUi();

  expect(box.textContent).toContain("Main Hall · Venue Recording");
  expect(box.textContent).toContain("OGG · 5:00");
  expect(box.textContent).toContain("2 parts");
  expect(box.textContent).toContain("Space");
  expect(box.textContent).toContain("Main Hall");
  expect(box.querySelector("audio")?.getAttribute("src")).toBe("blob:webaudio-wav-fallback");
  expect(box.textContent).not.toContain("Import transcript");

  await applyLanguages(["zh-Hans"]);
  await act(async () => root.render(createElement(ArchivePage, { ...baseProps, t: appWords("archive") })));
  await settleUi();
  expect(box.textContent).toContain("Main Hall · 整场录音");
  expect(box.textContent).toContain("空间");

  await act(async () => root.unmount());

  device.seed(CURATOR, {
    type: "arc/hide",
    key: reelRef,
    to: CITY,
    at: NOW - 10_000,
    body: {},
  });
  const hiddenForResident = await readWorld();
  expect(hiddenForResident.blocks.get(reelBlockId)?.state).toBe("hide");
  expect(hiddenForResident.blocks.get(reelBlockId)?.may.see).toBe(false);

  device.as(CURATOR);
  const hiddenForCurator = await readWorld();
  expect(hiddenForCurator.blocks.get(reelBlockId)?.may.see).toBe(true);
  expect(hiddenForCurator.blocks.get(reelBlockId)?.may.open).toBe(true);

  device.dispose();
});
