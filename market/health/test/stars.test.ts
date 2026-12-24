import { expect, it } from "vitest";
import { sparksOf, veilAt } from "../src/client/room/stars.ts";

it("turns each solid pixel of the picture into one spark that starts where the pixel was and flies outward", () => {
  const px = new Uint8ClampedArray(4 * 4 * 4);
  px.set([200, 100, 220, 255], 0);
  px.set([10, 20, 30, 40], 4);
  px.set([90, 190, 170, 255], 4 * 15);
  const [first, last, ...rest] = sparksOf(px, 4, { x: 100, y: 50, size: 184 }, 390, 844, () => 0.5);
  expect(rest).toEqual([]);
  expect(first).toMatchObject({ x: 123, y: 73, from: [200, 100, 220] });
  expect(first && first.toX < first.x && first.toY < first.y).toBe(true);
  expect(last && last.toX > last.x && last.toY > last.y).toBe(true);
});

it("darkens the page for the stars and always gives it back", () => {
  expect(veilAt(0)).toBe(0);
  expect(veilAt(1)).toBeGreaterThan(0.8);
  expect(veilAt(2.35)).toBe(0);
  expect(veilAt(9)).toBe(0);
});
