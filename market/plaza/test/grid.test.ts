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

test("recent videos get an opening, duplicate covers and shared credits yield to fresh perspectives", () => {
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
  expect(ranked[4]).toBe(inputs.at(-1));
  const older = work(35, "f", "video", 721);
  const expired = [...recommend([...inputs.slice(0, -1), older], [])];
  expect(expired.slice(0, 5)).not.toContain(older);
  expect(expired).toContain(older);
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
  const initial = arrange(items, width, batch);
  const grid = arrange(items, width, items.length);
  expect(grid.tiles.slice(0, batch)).toEqual(initial.tiles);
  expect(grid.tiles[0]?.bottom).toBeGreaterThanOrEqual(210);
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

test("a translated headline or a late excerpt cannot move the next story", () => {
  const article = { ...work(2, "a", "article"), cover: { cid: "cover", mime: "image/jpeg", w: 900, h: 1200 } };
  const tail = Array.from({ length: 15 }, (_, i) => work(20 + i, "a"));
  const before = arrange([article, ...tail], 360, 16);
  const after = arrange([{ ...article, title: "Long ".repeat(80) }, ...tail], 360, 16);
  expect(after.tiles.slice(1)).toEqual(before.tiles.slice(1));
  expect(before.tiles[0]?.media).toBeLessThan(before.size);
  expect(before.tiles[0]?.bottom).toBeGreaterThan(before.size * 1.5);
});

test("the first phone rows alternate articles with other work and include a clip", () => {
  const works = [work(0, "a"), work(1, "b", "article"), work(2, "c", "article"), work(3, "d"), work(4, "e", "video", 120)];
  expect(prefix(recommend(works, []))(5).map((w) => w.kind)).toEqual(["photo", "article", "photo", "article", "video"]);
});

test("the mixed feed reaches older articles without allowing a run of long reads", () => {
  const photos = Array.from({ length: 200 }, (_, i) => work(i, String(i % 12)));
  const articles = Array.from({ length: 12 }, (_, i) => work(300 + i, `story${i}`, "article", 6 + i));
  const ranked = prefix(recommend([...photos, ...articles], []))(24);
  expect(ranked.filter((w) => w.kind === "article").length).toBeGreaterThanOrEqual(8);
  for (let i = 0; i < ranked.length; i++) {
    expect(ranked.slice(i, i + 5).filter((w) => w.kind === "article").length).toBeLessThanOrEqual(2);
    if (ranked[i]?.kind === "article") expect(ranked[i + 1]?.kind).not.toBe("article");
  }
  expect([...recommend(articles, [])]).toHaveLength(12);
  const burst = Array.from({ length: 80 }, (_, i) => work(i, "same", "article"));
  const photo = work(90, "same", "photo");
  expect(prefix(recommend([...burst, photo], []))(2)).toEqual([burst[0], photo]);
});

test.each(["photo", "article", "video"] as const)("a community star promotes one %s and keeps the newest item first", (kind) => {
  const works = Array.from({ length: 150 }, (_, i) => work(i, "one", kind));
  const target = { ...work(151, "one", kind, 10), starred: true };
  const before = [...recommend([...works, { ...target, starred: false }], [])];
  const after = [...recommend([...works, target], [])];
  expect(before.findIndex((w) => w.id === target.id)).toBeGreaterThan(64);
  expect(after.slice(0, 2)).toEqual([works[0], target]);
  expect(new Set(after.map((w) => w.id)).size).toBe(151);
  expect(after.filter((w) => w.id === target.id)).toHaveLength(1);
  const held = [...recommend([...works, target], [], new Set())];
  expect(held.map((w) => w.id)).toEqual(before.map((w) => w.id));
});
