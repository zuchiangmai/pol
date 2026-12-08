// @vitest-environment happy-dom

import { probeImageMeta } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { readFileBytes } from "../src/client/cards.ts";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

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

function makeCr3Fixture(rawW: number, rawH: number, orientation: number): Uint8Array<ArrayBuffer> {
  const ftyp = box("ftyp", ascii("crx "), u32be(1), ascii("crx "), ascii("isom"));
  const jpeg = makeValidJpeg(rawW, rawH);
  const tiff = concat([
    ascii("II"),
    u16le(42),
    u32le(8),
    u16le(1),
    u16le(0x0112),
    u16le(3),
    u32le(1),
    u16le(orientation),
    u16le(0),
    u32le(0),
  ]);
  const canonUuid = box(
    "uuid",
    new Uint8Array([0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48]),
    box("CMT1", tiff),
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

test("post readFileBytes converts empty-MIME Canon .CR3 and .CR2 files into real 0xFF 0xD8 0xFF image/jpeg bytes", async () => {
  const cr3 = new File([makeCr3Fixture(180, 120, 6)], "IMG_1001.CR3", { type: "" });
  const cr2 = new File([makeCr2Fixture(220, 140, 8)], "IMG_1002.CR2", { type: "" });

  const out1 = await readFileBytes(cr3);
  expect(out1.mime).toBe("image/jpeg");
  expect([out1.bytes[0], out1.bytes[1], out1.bytes[2]]).toEqual([0xff, 0xd8, 0xff]);
  expect(probeImageMeta(out1.bytes)).toEqual({ type: "image/jpeg", w: 120, h: 180, orientation: 6 });

  const out2 = await readFileBytes(cr2);
  expect(out2.mime).toBe("image/jpeg");
  expect([out2.bytes[0], out2.bytes[1], out2.bytes[2]]).toEqual([0xff, 0xd8, 0xff]);
  expect(probeImageMeta(out2.bytes)).toEqual({ type: "image/jpeg", w: 140, h: 220, orientation: 8 });
});

test("headless post.uploadMedia extracts real image/jpeg and portrait dimensions from Canon .CR3 offline", async () => {
  const device = start(postApp, { me: ADA, city: CITY, residents: [ADA], offline: true, hangHost: true });
  const model = device.model<PostModel>("post");

  const res = await model.commands.uploadMedia.run({
    bytes: makeCr3Fixture(240, 160, 6),
    mime: "image/x-canon-cr3",
    alt: "IMG_1001.CR3",
  });
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.data.mime).toBe("image/jpeg");
  expect(res.data.width).toBe(160);
  expect(res.data.height).toBe(240);

  const kept = await device.ctx.files.read(res.data.cid);
  expect(kept).toBeDefined();
  expect([kept?.[0], kept?.[1], kept?.[2]]).toEqual([0xff, 0xd8, 0xff]);

  device.dispose();
});
