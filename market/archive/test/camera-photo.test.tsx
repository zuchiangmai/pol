// @vitest-environment happy-dom

import { cell, probeImageMeta } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import { prepareCameraImageBlob } from "@pol/ui/helpers";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { shrink } from "../src/client/lib/image.ts";
import { addFiles, groups, verdict } from "../src/client/lib/intake.ts";
import { archiveCommands } from "../src/commands.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, ArcNewItem } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const CITY = "did:zu:city";
const ME = "did:zu:ada";

const concat = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
};
const u16be = (v: number): Uint8Array<ArrayBuffer> => new Uint8Array([(v >>> 8) & 0xff, v & 0xff]);
const u16le = (v: number): Uint8Array<ArrayBuffer> => new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
const u32be = (v: number): Uint8Array<ArrayBuffer> => new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
const u32le = (v: number): Uint8Array<ArrayBuffer> => new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
const ascii = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(s, (c) => c.charCodeAt(0));
const box = (type: string, ...payloads: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const body = concat(payloads);
  return concat([u32be(8 + body.byteLength), ascii(type), body]);
};
const fullBox = (type: string, version: number, flags: number, ...payloads: readonly Uint8Array[]): Uint8Array<ArrayBuffer> =>
  box(type, new Uint8Array([version & 0xff, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]), ...payloads);

function makeValidJpeg(w: number, h: number): Uint8Array<ArrayBuffer> {
  const dqt = new Uint8Array(69);
  dqt[0] = 0xff;
  dqt[1] = 0xdb;
  dqt[2] = 0x00;
  dqt[3] = 0x43;
  dqt.fill(0x10, 5);
  return concat([
    new Uint8Array([0xff, 0xd8]),
    dqt,
    new Uint8Array([0xff, 0xc0, 0x00, 0x0b, 0x08]),
    u16be(h),
    u16be(w),
    new Uint8Array([0x01, 0x01, 0x11, 0x00]),
    new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0xff, 0xd9]),
  ]);
}

function makeTiffOrientation(orientation: number): Uint8Array {
  return concat([ascii("II"), u16le(42), u32le(8), u16le(1), u16le(0x0112), u16le(3), u32le(1), u16le(orientation), u16le(0), u32le(0)]);
}

function makeCr3Fixture(rawW: number, rawH: number, orientation: number): Uint8Array<ArrayBuffer> {
  const ftyp = box("ftyp", ascii("crx "), u32be(1), ascii("crx "), ascii("isom"));
  const jpeg = makeValidJpeg(rawW, rawH);
  const cmt1 = box("CMT1", makeTiffOrientation(orientation));
  const canonUuid = box(
    "uuid",
    new Uint8Array([0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48]),
    cmt1,
  );
  const buildMoov = (offset: number): Uint8Array => {
    const stsz = fullBox("stsz", 0, 0, u32be(jpeg.byteLength), u32be(1));
    const stsc = fullBox("stsc", 0, 0, u32be(1), u32be(1), u32be(1), u32be(1));
    const co64 = fullBox("co64", 0, 0, u32be(1), u32be(0), u32be(offset));
    return box("moov", canonUuid, box("trak", box("mdia", box("minf", box("stbl", stsz, stsc, co64)))));
  };
  const probe = buildMoov(0);
  const moov = buildMoov(ftyp.byteLength + probe.byteLength + 8);
  return concat([ftyp, moov, box("mdat", jpeg)]);
}

function makeCr2Fixture(rawW: number, rawH: number, orientation: number): Uint8Array<ArrayBuffer> {
  const jpeg = makeValidJpeg(rawW, rawH);
  const ifd0Offset = 16;
  const jpegOffset = ifd0Offset + 2 + 3 * 12 + 4;
  const entry = (tag: number, ty: number, count: number, val: number): Uint8Array =>
    concat([u16le(tag), u16le(ty), u32le(count), ty === 3 && count === 1 ? concat([u16le(val), u16le(0)]) : u32le(val)]);
  return concat([
    ascii("II"),
    u16le(42),
    u32le(ifd0Offset),
    ascii("CR"),
    new Uint8Array([2, 0]),
    u32le(0),
    u16le(3),
    entry(0x0111, 4, 1, jpegOffset),
    entry(0x0112, 3, 1, orientation),
    entry(0x0117, 4, 1, jpeg.byteLength),
    u32le(0),
    jpeg,
  ]);
}

function makeHifFixture(): Uint8Array<ArrayBuffer> {
  const ftyp = box("ftyp", ascii("mif1"), u32be(0), ascii("mif1"), ascii("heix"));
  const pitm = fullBox("pitm", 0, 0, u16be(1));
  const infe = (id: number, type: string): Uint8Array => fullBox("infe", 2, 0, u16be(id), u16be(0), ascii(type), new Uint8Array([0]));
  const iinf = fullBox("iinf", 0, 0, u16be(3), infe(1, "grid"), infe(2, "hvc1"), infe(3, "jpeg"));
  const iref = fullBox("iref", 0, 0, box("dimg", u16be(1), u16be(2), u16be(2), u16be(2)));
  const hvcc = new Uint8Array(23);
  hvcc[0] = 1;
  hvcc[1] = 1;
  hvcc[2] = 0x60;
  hvcc[6] = 0xb0;
  hvcc[12] = 120;
  hvcc[21] = 3;
  const ipco = box("ipco", box("hvcC", hvcc), fullBox("ispe", 0, 0, u32be(64), u32be(64)), box("irot", new Uint8Array([3])));
  const ipma = fullBox("ipma", 0, 0, u32be(2), u16be(1), new Uint8Array([1, 0x83]), u16be(2), new Uint8Array([2, 0x81, 2]));
  const iprp = box("iprp", ipco, ipma);
  const grid = new Uint8Array([0, 0, 0, 1, 0, 128, 0, 64]);
  const idat = box("idat", grid);
  const tile = new Uint8Array([0, 0, 0, 2, 0x26, 0x01]);
  const jpeg = makeValidJpeg(128, 64);
  const buildMeta = (mdatDataStart: number): Uint8Array => {
    const iloc = fullBox(
      "iloc",
      1,
      0,
      new Uint8Array([0x44, 0x00]),
      u16be(3),
      concat([u16be(1), u16be(1), u16be(0), u16be(1), u32be(0), u32be(grid.byteLength)]),
      concat([u16be(2), u16be(0), u16be(0), u16be(1), u32be(mdatDataStart), u32be(tile.byteLength)]),
      concat([u16be(3), u16be(0), u16be(0), u16be(1), u32be(mdatDataStart + tile.byteLength), u32be(jpeg.byteLength)]),
    );
    return fullBox("meta", 0, 0, pitm, iinf, iref, iprp, idat, iloc);
  };
  const probe = buildMeta(0);
  const meta = buildMeta(ftyp.byteLength + probe.byteLength + 8);
  return concat([ftyp, meta, box("mdat", tile, jpeg)]);
}

let root: Context | undefined;
let frame: Framed | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await root?.fiber.dispose();
  root = undefined;
  frame = undefined;
  document.body.replaceChildren();
});

test("headless archive.addItem extracts image/jpeg and portrait (w, h) from .CR3 and .CR2 offline (dead-host) and syncs cleanly", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true });
  const model = device.model<ArchiveModel>("archive");

  const chan = await model.commands.newChannel.run({ title: "Camera Roll" });
  expect(chan.ok).toBe(true);
  if (!chan.ok) return;

  const cr3 = makeCr3Fixture(160, 100, 6);
  const cr2 = makeCr2Fixture(200, 120, 8);

  const r1 = await model.commands.addItem.run({
    channel: chan.data.code,
    kind: "image",
    name: "IMG_0042.CR3",
    bytes: cr3,
  });
  const r2 = await model.commands.addItem.run({
    channel: chan.data.code,
    kind: "image",
    name: "IMG_0043.CR2",
    bytes: cr2,
  });
  expect(r1.ok && r2.ok).toBe(true);
  if (!r1.ok || !r2.ok) return;

  const offlineSnap = model.sources.archive.getSnapshot();
  const b1 = offlineSnap.blocks.get(r1.data.id);
  const b2 = offlineSnap.blocks.get(r2.data.id);
  expect(b1?.pending).toBe(true);
  expect(b1?.picType).toBe("image/jpeg");
  expect([b1?.w, b1?.h]).toEqual([100, 160]);
  expect(b2?.pending).toBe(true);
  expect(b2?.picType).toBe("image/jpeg");
  expect([b2?.w, b2?.h]).toEqual([120, 200]);

  const stored = await model.commands.readFile.run({ cid: b1?.pic ?? "" });
  expect(stored.ok).toBe(true);
  if (stored.ok) {
    expect(stored.data.bytes[0]).toBe(0xff);
    expect(stored.data.bytes[1]).toBe(0xd8);
    expect(probeImageMeta(stored.data.bytes)).toEqual({ type: "image/jpeg", w: 100, h: 160, orientation: 6 });
  }

  device.online(true);
  await device.settle();
  const syncedSnap = model.sources.archive.getSnapshot();
  expect(syncedSnap.blocks.get(r1.data.id)?.pending).toBe(false);
  expect(syncedSnap.blocks.get(r2.data.id)?.pending).toBe(false);

  device.dispose();
});

test("intake classifies empty-MIME .CR3 and .HIF files as images without 200 MB raw pre-shrink rejection", () => {
  const cr3 = new File([makeCr3Fixture(160, 100, 6)], "IMG_0042.CR3", { type: "" });
  Object.defineProperty(cr3, "size", { value: 212 * 1024 * 1024 });
  const hif = new File([makeHifFixture()], "IMG_0043.HIF", { type: "" });
  const png = new File([new Uint8Array([1, 2, 3])], "poster.png", { type: "image/png" });

  let seq = 0;
  const previewCalls: string[] = [];
  const items = addFiles(
    [],
    [cr3, hif, png],
    () => `i${seq++}`,
    (f) => {
      previewCalls.push(f.name);
      return `blob:${f.name}`;
    },
  );
  expect(items.map((x) => [x.title, x.kind])).toEqual([
    ["IMG_0042", "image"],
    ["IMG_0043", "image"],
    ["poster", "image"],
  ]);
  expect(previewCalls).toEqual(["poster.png"]);
  const first = items[0];
  expect(first).toBeDefined();
  if (first) {
    expect(verdict(first, false)).toBe("");
    expect(verdict(first, true)).toBe("");
  }
  expect(groups(items).map((g) => [g.key, g.items.length])).toEqual([["image", 3]]);
});

test("prepareCameraImageBlob stitches grid .HIF tiles via WebCodecs VideoDecoder and shrink rotates portrait .CR3 once", async () => {
  const closedFrames: number[] = [];
  const drawCalls: [number, number][] = [];

  class FakeEncodedVideoChunk {
    readonly data: Uint8Array;
    constructor(init: { readonly type: string; readonly timestamp: number; readonly data: Uint8Array }) {
      this.data = init.data;
    }
  }

  class FakeVideoDecoder {
    static async isConfigSupported(cfg: { readonly codec: string }) {
      return { supported: cfg.codec.startsWith("hvc1.") };
    }
    state = "unconfigured";
    readonly #out: (frame: { close(): void }) => void;
    constructor(init: { output: (frame: { close(): void }) => void }) {
      this.#out = init.output;
    }
    configure() {
      this.state = "configured";
    }
    decode() {
      const id = closedFrames.length;
      this.#out({
        close() {
          closedFrames.push(id);
        },
      });
    }
    async flush() {}
    close() {
      this.state = "closed";
    }
  }

  vi.stubGlobal("VideoDecoder", FakeVideoDecoder);
  vi.stubGlobal("EncodedVideoChunk", FakeEncodedVideoChunk);

  const jpegOut = makeValidJpeg(64, 128);
  const b64 = btoa(String.fromCharCode(...jpegOut));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        drawImage(_src: unknown, x: number, y: number) {
          drawCalls.push([x, y]);
        },
        transform() {},
        setTransform() {},
        fillRect() {},
        getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
      }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(`data:image/jpeg;base64,${b64}`);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
    const copy = new Uint8Array(jpegOut.byteLength);
    copy.set(jpegOut);
    cb(new Blob([copy], { type: "image/jpeg" }));
  });

  const hifFile = new File([makeHifFixture()], "IMG_0043.HIF", { type: "" });
  const decodedHif = await prepareCameraImageBlob(hifFile, hifFile.name);
  expect(decodedHif.isCamera).toBe(true);
  expect(decodedHif.blob.type).toBe("image/jpeg");
  expect(closedFrames).toHaveLength(2);
  expect(drawCalls.slice(0, 2)).toEqual([
    [0, 0],
    [64, 0],
  ]);

  class FakeImage {
    naturalWidth = 160;
    naturalHeight = 100;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_u: string) {
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal("Image", FakeImage);

  const cr3File = new File([makeCr3Fixture(160, 100, 6)], "IMG_0042.CR3", { type: "" });
  const shrunk = await shrink(cr3File);
  expect([shrunk.w, shrunk.h]).toEqual([100, 160]);
});

test("dropping IMG_0042.CR3 and IMG_0043.HIF with empty MIME onto an archive event page places both in Images with async JPEG previews", async () => {
  await applyLanguages(["en"]);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const added: { chan: string; item: ArcNewItem }[] = [];
  const archiveSnap: Archive = archiveOf({});
  const archiveCell = cell(archiveSnap);
  const commands = archiveCommands({
    readArchive: async () => archiveCell.getSnapshot(),
    setPref: async () => {},
    newChannel: async () => data.TOPIC,
    async addItem(chan, item) {
      added.push({ chan, item });
      return "9".repeat(64);
    },
    addDeck: async () => "9".repeat(64),
    composeArticle: async () => {
      throw new Error("Unexpected slide transcript");
    },
    connect: async () => {},
    autoCollect: async () => {},
    reorder: async () => {},
    edit: async () => {},
    dropChannel: async () => {},
    comment: async () => {},
    mark: async () => {},
    saveFlips: async () => {},
    setCredits: async () => {},
    setCollectionCredits: async () => {},
    saveArticle: async () => {},
    translateTake: async () => ({ done: 0, total: 0 }),
    transcribeTake: async () => {},
    transcriptVersions: async () => ({ previous: { segs: [] }, current: { segs: [] } }),
    importTranscript: async () => 0,
    fillCard: async () => {},
    card: async () => ({}),
    readFile: async () => undefined,
    loadTapes: async () => {},
    loadSearchTranscripts: () => {},
    loadReports: async () => {},
    design: async () => ({ items: [] }),
  });

  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  frame = await framed(root);
  await root.use(client);
  await root.use(
    guarded(
      { apply: (c: Context) => void c.provide("model.archive", { sources: { archive: archiveCell, pref: cell({}) }, commands }) },
      "archive",
    ),
  );
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "archive")).toBe(true));

  const box = frame.box;
  frame.open("archive", `c/${data.EVENT}`);
  await vi.waitFor(() => expect(box.querySelector(".ar-wc")).not.toBeNull(), { timeout: 5000 });

  const cr3 = new File([makeCr3Fixture(160, 100, 6)], "IMG_0042.CR3", { type: "" });
  const hif = new File([makeHifFixture()], "IMG_0043.HIF", { type: "" });
  const target = box.querySelector(".ar-wc") as HTMLElement;

  const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(dropEvent, "dataTransfer", {
    value: { types: ["Files"], files: [cr3, hif], dropEffect: "none", getData: () => "" },
  });
  target.dispatchEvent(dropEvent);

  await vi.waitFor(() => expect(document.querySelector(".aa-sheet")).not.toBeNull());
  expect(document.querySelectorAll(".aa-pic")).toHaveLength(2);
  expect(document.querySelectorAll(".aa-row.skip")).toHaveLength(0);

  await vi.waitFor(() => {
    const imgs = [...document.querySelectorAll<HTMLImageElement>(".aa-pic img")];
    expect(imgs).toHaveLength(2);
    expect(imgs.every((img) => img.src.startsWith("blob:"))).toBe(true);
  });
});
