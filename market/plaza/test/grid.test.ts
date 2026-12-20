import { expect, test, vi } from "vitest";
import { arrange, geometry, nearby } from "../src/client/grid.ts";
import type { PlazaWork } from "../src/model.ts";
import { prefix, recommend } from "../src/recommend.ts";

const HOUR = 3_600_000;
function work(index: number, eventId: string, kind: PlazaWork["kind"] = "photo", hours = index / 60): PlazaWork {
  return { id: String(index), blockId: String(index), at: 500 * HOUR - hours * HOUR, title: "", eventId, kind };
}

test("the latest publication leads, a same-day burst cannot bury another same-day event or recap, and older days stay behind today", () => {
  const photos = Array.from({ length: 400 }, (_, i) => work(i, "one"));
  const secondEvent = work(401, "two");
  const todayArticle = work(402, "three", "article", 8);
  const todayVideo = work(403, "five", "video", 9);
  const oldVideo = work(404, "four", "video", 250);
  const inputs = [...photos, secondEvent, todayArticle, todayVideo, oldVideo];
  const take = prefix(recommend(inputs, []));
  const opening = take(6);
  expect(opening.map((w) => w.eventId)).toEqual(["one", "two", "one", "three", "one", "five"]);
  expect(take(2)).toEqual(opening.slice(0, 2));
  const ranked = take(500);
  expect(ranked.slice(0, 6)).toEqual(opening);
  expect(ranked.at(-1)).toBe(oldVideo);
  expect(ranked).toEqual([...recommend(inputs, [])]);
  expect(ranked).toHaveLength(inputs.length);
  expect(new Set(ranked)).toEqual(new Set(inputs));
});

test("duplicate covers and repeated media creators yield locally while older-day videos stay in chronological order", () => {
  const cover = { cid: "x", mime: "image/jpeg", w: 400, h: 300 };
  const creator = [{ did: "did:zu:creator", name: "Creator" }];
  const sameDayClip = work(35, "f", "video", 8);
  const inputs = [
    { ...work(1, "a"), cover, creator },
    { ...work(2, "b"), cover },
    { ...work(3, "c"), creator },
    work(4, "d"),
    ...Array.from({ length: 30 }, (_, i) => work(i + 5, "e")),
    sameDayClip,
  ];
  const ranked = [...recommend(inputs, [])];
  expect(ranked.slice(0, 2)).toEqual([inputs[0], inputs[3]]);
  expect(ranked.indexOf(sameDayClip)).toBeLessThan(10);
  const older = work(35, "f", "video", 48);
  const chronological = [...recommend([...inputs.slice(0, -1), older], [])];
  expect(chronological.at(-1)).toBe(older);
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

test("new recaps and articles always appear in strict chronological order ahead of older works, even from the same event and creator", () => {
  const compiler = [{ did: "did:zu:editor", name: "Editor" }];
  const cover = { cid: "shared-cover", mime: "image/jpeg", w: 800, h: 600 };
  const recapNewest = { ...work(1, "summit", "recap", 0.2), creator: compiler, cover };
  const recapSecond = { ...work(2, "summit", "recap", 0.4), creator: compiler, cover };
  const articleThird = { ...work(3, "summit", "article", 0.6), creator: compiler };
  const olderPhoto = work(4, "other-event", "photo", 2);
  const olderVideo = work(5, "video-event", "video", 4);
  const yesterdayRecap = work(6, "yesterday-event", "recap", 28);

  const ranked = [...recommend([recapNewest, recapSecond, articleThird, olderPhoto, olderVideo, yesterdayRecap], [])];
  expect(ranked).toEqual([recapNewest, recapSecond, articleThird, olderPhoto, olderVideo, yesterdayRecap]);

  const midPhoto = work(11, "e2", "photo", 0.5);
  const mixed = [work(10, "e1", "photo", 0.1), recapNewest, recapSecond, midPhoto, articleThird, olderPhoto, yesterdayRecap];
  const mixedRanked = [...recommend(mixed, [])];
  const readingOnly = mixedRanked.filter((w) => w.kind === "recap" || w.kind === "article");
  expect(readingOnly).toEqual([recapNewest, recapSecond, articleThird, yesterdayRecap]);
  expect(mixedRanked.indexOf(recapSecond)).toBeLessThan(mixedRanked.indexOf(midPhoto));
  expect(mixedRanked.indexOf(articleThird)).toBeLessThan(mixedRanked.indexOf(olderPhoto));
});

test.each(["photo", "recap", "article", "video"] as const)(
  "a recent coordinator star promotes one %s keeping the newest item first, while multi-day-old stars do not jump ahead of new works",
  (kind) => {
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

    const staleStar = { ...work(152, "other", kind, 72), starred: true };
    const withStale = [...recommend([...works, staleStar], [])];
    expect(withStale.at(-1)).toBe(staleStar);
  },
);
