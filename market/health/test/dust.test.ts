import { expect, it } from "vitest";
import { grainsOf, placeOf } from "../src/client/room/dust.ts";

it("turns each visible bit of the picture into a grain, the windward side leaving first", () => {
  const px = new Uint8ClampedArray(4 * 4 * 4);
  px.set([200, 100, 220, 255], 4 * 3);
  px.set([90, 190, 170, 255], 4 * 12);
  const [right, left, ...rest] = grainsOf(px, 4, () => 0.5);
  expect(rest).toEqual([]);
  expect(right).toMatchObject({ x: 6, y: 0, color: "rgb(200 100 220 / 1)" });
  expect(right && left && right.from < left.from).toBe(true);
});

it("lets a grain go from exactly where it was, then drift up and fade to nothing", () => {
  const g = { x: 40, y: 80, drift: 30, rise: 40, sway: 1, life: 1 };
  expect(placeOf(g, 0)).toEqual([40, 80, 1, 2]);
  const [x, y, alpha] = placeOf(g, 1);
  expect(x).toBeGreaterThan(55);
  expect(y).toBeLessThan(50);
  expect(alpha).toBe(0);
});
