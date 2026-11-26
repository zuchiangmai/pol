// The city's logo as the site's icon (zumind 0180): a PNG or JPEG, square, at least 8 on a side; a WebP, or a
// picture of any other shape, is not one. The sizes are read from the pictures' own headers.

import { expect, test } from "vitest";
import { base64Bytes, ICON_MIN, iconType, iconTypeOf, pictureSize } from "../src/logo.ts";

/** The start of a PNG: its signature and IHDR, which say its width and height. */
function png(w: number, h: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(out.buffer).setUint32(16, w);
  new DataView(out.buffer).setUint32(20, h);
  out.set([8, 6, 0, 0, 0], 24);
  return out;
}

/** The start of a JPEG: SOI, an APP0 and an APP1 segment (as a camera writes them), a DHT, then the start of frame. */
function jpeg(w: number, h: number, frame = 0xc0): Uint8Array {
  const app0 = [0xff, 0xe0, 0, 16, ...Array.from({ length: 14 }, () => 0)];
  const app1 = [0xff, 0xe1, 0x01, 0x02, ...Array.from({ length: 0x100 }, () => 0x45)];
  const dht = [0xff, 0xc4, 0, 4, 0, 0];
  const sof = [0xff, frame, 0, 17, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 3];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...app1, ...dht, ...sof, ...Array.from({ length: 16 }, () => 0)]);
}

const dataUrl = (type: string, bytes: Uint8Array): string => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

test("base64 is read as Node reads it", () => {
  const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 37 + 11) % 256);
  for (const n of [0, 1, 2, 3, 4, 5, 998, 1000]) {
    const text = Buffer.from(bytes.subarray(0, n)).toString("base64").replace(/=+$/, "");
    expect(Buffer.from(base64Bytes(text)).equals(Buffer.from(bytes.subarray(0, n)))).toBe(true);
  }
});

test("a PNG's and a JPEG's width and height come from their headers", () => {
  expect(pictureSize("image/png", png(192, 144))).toEqual({ w: 192, h: 144 });
  expect(pictureSize("image/png", png(70000, 3))).toEqual({ w: 70000, h: 3 });
  expect(pictureSize("image/jpeg", jpeg(640, 480))).toEqual({ w: 640, h: 480 });
  // A progressive JPEG's frame (C2) too; a DHT (C4) before it is not a frame.
  expect(pictureSize("image/jpeg", jpeg(96, 96, 0xc2))).toEqual({ w: 96, h: 96 });
  // Bytes that are not the picture they say.
  expect(pictureSize("image/png", jpeg(96, 96))).toBeUndefined();
  expect(pictureSize("image/jpeg", png(96, 96))).toBeUndefined();
  expect(pictureSize("image/png", png(96, 96).subarray(0, 20))).toBeUndefined();
  expect(pictureSize("image/jpeg", jpeg(96, 96).subarray(0, 200))).toBeUndefined();
});

test("a square PNG or JPEG of at least 8 is the site's icon; WebP, another shape or a smaller one is not", () => {
  expect(iconType("image/png", png(192, 192))).toBe("image/png");
  expect(iconType("image/jpeg", jpeg(96, 96))).toBe("image/jpeg");
  expect(iconType("image/png", png(ICON_MIN, ICON_MIN))).toBe("image/png");
  expect(iconType("image/png", png(ICON_MIN - 1, ICON_MIN - 1))).toBeUndefined();
  expect(iconType("image/png", png(256, 128))).toBeUndefined();
  expect(iconType("image/jpeg", jpeg(640, 480))).toBeUndefined();
  expect(iconType("image/webp", png(192, 192))).toBeUndefined();
  expect(iconType("image/svg+xml", png(192, 192))).toBeUndefined();
});

test("a card's logo, a data: URL, is read the same way", () => {
  expect(iconTypeOf(dataUrl("image/png", png(192, 192)))).toBe("image/png");
  expect(iconTypeOf(dataUrl("image/jpeg", jpeg(144, 144)))).toBe("image/jpeg");
  expect(iconTypeOf(dataUrl("image/png", png(256, 200)))).toBeUndefined();
  // A logo kept as WebP before (大使馆 kept them so until zumind 0180) is not the site's icon.
  expect(iconTypeOf(dataUrl("image/webp", png(192, 192)))).toBeUndefined();
  for (const bad of ["", "https://example.com/logo.png", "data:image/png,raw", "data:image/png;base64,***"])
    expect(iconTypeOf(bad)).toBeUndefined();
});
