import { expect, test, vi } from "vitest";
import { arrange, geometry, nearby } from "../src/client/grid.ts";
import type { PlazaWork } from "../src/model.ts";
import { prefix, recommend } from "../src/recommend.ts";

const HOUR = 3_600_000;
function work(index: number, eventId: string, kind: PlazaWork["kind"] = "photo", hours = index / 60): PlazaWork {
  return { id: String(index), blockId: String(index), at: 500 * HOUR - hours * HOUR, title: "", eventId, kind };
}

test("the latest publication leads, a burst cannot bury a second event, an article or a recent video", () => {
  const photos = Array.from({ length: 400 }, (_, i) => work(i, "one"));
  const inputs = [...photos, work(401, "two"), work(402, "three", "article", 8), work(403, "four", "video", 250)];
  const take = prefix(recommend(inputs, []));
  const opening = take(5);
  expect(opening.map((w) => w.eventId)).toEqual(["one", "three", "two", "one", "four"]);
  expect(take(2)).toEqual(opening.slice(0, 2));
  const ranked = take(500);
  expect(ranked.slice(0, 5)).toEqual(opening);
  expect(ranked).toEqual([...recommend(inputs, [])]);
  expect(ranked).toHaveLength(inputs.length);
  expect(new Set(ranked)).toEqual(new Set(inputs));
});

test("old videos wait their turn, duplicate covers and shared credits yield to fresh perspectives", () => {
  const cover = { cid: "x", mime: "image/jpeg", w: 400, h: 300 };
  const creator = [{ did: "did:zu:creator", name: "Creator" }];
  const inputs = [
    { ...work(1, "a"), cover, creator },
    { ...work(2, "b"), cover },
    { ...work(3, "c"), creator },
    work(4, "d"),
    ...Array.from({ length: 30 }, (_, i) => work(i + 5, "e")),
    work(35, "f", "video", 337),
  ];
  const ranked = [...recommend(inputs, [])];
  expect(ranked.slice(0, 2)).toEqual([inputs[0], inputs[3]]);
  expect(ranked.at(-1)).toBe(inputs.at(-1));
});

test("ranking reads only the requested prefix and does not repeat work", () => {
  const order = recommend(
    Array.from({ length: 10000 }, (_, i) => work(i, String(i))),
    [],
  );
  const next = vi.spyOn(order, "next");
  const take = prefix(order);
  const first = take(24);
  expect(next).toHaveBeenCalledTimes(24);
  expect(take(48).slice(0, 24)).toEqual(first);
  expect(take(12)).toEqual(first.slice(0, 12));
  expect(next).toHaveBeenCalledTimes(48);
});

test.each([360, 1280, 1980])("at %dpx appending never moves a placed tile and viewport lookup agrees with a full scan", (width) => {
  const items = Array.from({ length: 10000 }, (_, i) => {
    const item = work(i, "a", i % 9 === 0 ? "article" : i % 7 === 0 ? "video" : "photo");
    return i % 3 ? { ...item, cover: { cid: String(i), mime: "image/jpeg", w: 400, h: 40 + (i % 25) * 50 } } : item;
  });
  const { batch, gap } = geometry(width);
  const measured = new Map([["0", 137]]);
  const initial = arrange(items, width, batch, measured);
  const grid = arrange(items, width, items.length, measured);
  expect(grid.tiles.slice(0, batch)).toEqual(initial.tiles);
  expect(grid.tiles[0]?.bottom).toBe(137);
  const ends = new Map<number, number>();
  for (const tile of grid.tiles) {
    if (tile.top !== (ends.get(tile.left) ?? 0) || tile.left + grid.size > width + 0.01) throw new Error("tile collision or overflow");
    ends.set(tile.left, tile.bottom + gap);
  }
  for (const top of [0, grid.height / 2, grid.height - 800]) {
    const visible = nearby(grid, top, 800, "");
    expect(visible.length).toBeLessThan(115);
    expect(visible).toEqual(grid.tiles.filter((t) => t.top <= top + 1600 && t.bottom >= top - 440));
  }
  expect(nearby(grid, grid.height - 800, 800, "0")[0]?.work.id).toBe("0");
});
