// The city's logo as 大使馆 keeps it (zumind 0180): the whole picture in a square, centred, nothing cut off, as PNG
// at 192 on a side, or 144 when that takes too much of the card.

import { expect, test } from "vitest";
import { fitSquare, LOGO_BYTES, LOGO_SIDES, packSquare } from "../src/client/lib/image.ts";

test("a picture is scaled to fit the square whole and centred; a square one fills it", () => {
  expect(fitSquare(400, 200, 192)).toEqual({ x: 0, y: 48, w: 192, h: 96 });
  expect(fitSquare(200, 400, 192)).toEqual({ x: 48, y: 0, w: 96, h: 192 });
  expect(fitSquare(512, 512, 192)).toEqual({ x: 0, y: 0, w: 192, h: 192 });
  // A small picture is drawn up to the square too.
  expect(fitSquare(32, 32, 144)).toEqual({ x: 0, y: 0, w: 144, h: 144 });
  // A thin one keeps a line of at least one pixel.
  expect(fitSquare(10000, 1, 192)).toEqual({ x: 0, y: 95, w: 192, h: 1 });
  for (const [w, h] of [
    [640, 427],
    [3, 7],
    [1, 1],
  ] as const) {
    for (const side of LOGO_SIDES) {
      const at = fitSquare(w, h, side);
      expect(Math.max(at.w, at.h)).toBe(side);
      expect(at.x * 2 + at.w).toBeLessThanOrEqual(side);
      expect(at.x * 2 + at.w).toBeGreaterThanOrEqual(side - 1);
      expect(at.y * 2 + at.h).toBeGreaterThanOrEqual(side - 1);
    }
  }
});

test("the logo is the largest side that keeps within its bytes, each side a multiple of 48", () => {
  expect(LOGO_SIDES.every((side) => side % 48 === 0 && side > 48)).toBe(true);
  const asked: number[] = [];
  const sized = (big: number) => (side: number) => {
    asked.push(side);
    return "x".repeat(side === 192 ? big : 100);
  };
  expect(packSquare(sized(1000), LOGO_BYTES)).toHaveLength(1000);
  expect(asked).toEqual([192]);
  asked.length = 0;
  expect(packSquare(sized(LOGO_BYTES + 1), LOGO_BYTES)).toHaveLength(100);
  expect(asked).toEqual([192, 144]);
  // A PNG that cannot be packed at all, 144 on a side, still keeps within the bytes (4 bytes a pixel and one a row,
  // base64): so nothing falls back to JPEG.
  expect(Math.ceil(((144 * 144 * 4 + 144 + 200) * 4) / 3) + "data:image/png;base64,".length).toBeLessThan(LOGO_BYTES);
});
