import { expect, test } from "vitest";
import { type Bubble, type Cloud, cloud, NARROW, type Shape, WIDE } from "../src/client/lib/bubbles.ts";

const PHONE = 358;
const DESK = 720;
const READABLE = 72;
const TOUCH = 0.5;

const room = (views: readonly number[], quiet = 0): Bubble<string>[] => [
  ...views.map((n, i) => ({ key: `v${i}`, n })),
  { key: "quiet", n: quiet, quiet: true },
];

const ROOMS: readonly (readonly [readonly number[], number])[] = [
  [[1], 0],
  [[9], 2],
  [[6, 5], 0],
  [[4, 4, 1], 3],
  [[6, 5, 3, 2], 2],
  [[7, 3, 2, 1], 1],
  [[3, 3, 3, 3, 3], 3],
  [[20, 1, 1, 1, 1], 5],
  [[8, 7, 6, 5, 4], 30],
  [[12, 9, 7, 4, 2], 6],
  [[1, 1, 1, 1, 1], 1],
];

const SHAPES: readonly (readonly [string, Shape, number])[] = [
  ["a phone", NARROW, PHONE],
  ["a wide page", WIDE, DESK],
];

const boxOf = (c: Cloud<string>, width: number) => {
  const height = width / c.ratio;
  return { height, discs: c.spots.map((s) => ({ key: s.key, x: (s.x * width) / 100, y: (s.y * height) / 100, r: (s.d * width) / 200 })) };
};

for (const [name, shape, width] of SHAPES) {
  test(`on ${name} one to five views and those still thinking all fit the box, apart from each other, large enough to read`, () => {
    for (const [views, quiet] of ROOMS) {
      const c = cloud(room(views, quiet), shape);
      const { height, discs } = boxOf(c, width);
      expect(discs.map((d) => d.key).sort()).toEqual(
        room(views, quiet)
          .filter((x) => x.n > 0)
          .map((x) => x.key)
          .sort(),
      );
      for (const d of discs) {
        expect(d.x - d.r).toBeGreaterThanOrEqual(-TOUCH);
        expect(d.x + d.r).toBeLessThanOrEqual(width + TOUCH);
        expect(d.y - d.r).toBeGreaterThanOrEqual(-TOUCH);
        expect(d.y + d.r).toBeLessThanOrEqual(height + TOUCH);
        expect(2 * d.r).toBeGreaterThanOrEqual(READABLE);
      }
      discs.forEach((a, i) => {
        for (const b of discs.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r);
      });
      expect(height).toBeLessThanOrEqual(width * 1.25);
    }
  });
}

test("the same counts always give the same cloud, and the order views come in does not move the largest from first", () => {
  const items = room([3, 6, 5, 2], 2);
  expect(cloud(items, NARROW)).toEqual(cloud(items, NARROW));
  expect(cloud(items, WIDE)).toEqual(cloud([...items], WIDE));
  expect(cloud(items, NARROW).spots.map((s) => s.key)).toEqual(["v1", "v2", "v0", "v3", "quiet"]);
  expect(cloud(room([4, 4, 4]), NARROW).spots.map((s) => s.key)).toEqual(["v0", "v1", "v2"]);
});

test("a bubble's area follows its count, down to a floor that keeps its words readable", () => {
  const c = cloud(room([8, 4]), WIDE);
  const [big, small] = c.spots;
  expect(((small?.d ?? 0) / (big?.d ?? 1)) ** 2).toBeCloseTo(4 / 8, 5);
  const far = cloud(room([100, 1]), WIDE);
  expect((far.spots[1]?.d ?? 0) / (far.spots[0]?.d ?? 1)).toBeGreaterThan(0.5);
});

test("those still thinking are never the largest bubble, however many they are", () => {
  for (const shape of [NARROW, WIDE]) {
    const c = cloud(room([3, 2], 40), shape);
    const quiet = c.spots.find((s) => s.key === "quiet");
    const top = Math.max(...c.spots.filter((s) => s.key !== "quiet").map((s) => s.d));
    expect(quiet?.d).toBeLessThan(top);
    expect(c.spots.at(-1)?.key).toBe("quiet");
  }
});

test("a group of no one is left out, and a room of no one is an empty cloud", () => {
  expect(cloud(room([4, 0, 2]), NARROW).spots.map((s) => s.key)).toEqual(["v0", "v2"]);
  expect(cloud(room([0, 0]), NARROW)).toEqual({ ratio: 1, spots: [] });
  expect(cloud(room([], 3), WIDE).spots.map((s) => s.key)).toEqual(["quiet"]);
});

test("on a phone the largest bubble takes a good part of the width, and a wide page spreads the same room wider than tall", () => {
  const items = room([6, 5, 3, 2], 2);
  const narrow = cloud(items, NARROW);
  const wide = cloud(items, WIDE);
  expect(Math.max(...narrow.spots.map((s) => s.d))).toBeGreaterThan(30);
  expect(wide.ratio).toBeGreaterThan(1.5);
  expect(Math.max(...wide.spots.map((s) => s.d))).toBeLessThanOrEqual(WIDE.most * 100 + TOUCH);
});
