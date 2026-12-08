import type { OnDesk } from "@pol/ui-kit/app-look";
import { expect, test } from "vitest";
import { SHELF_GRID, wideSpansOf } from "../src/client/wide-shelves.ts";
import { pagesOf, spansOf, tiledIds } from "../src/tiles.ts";

test("the apps with a tile are those turned on, known, with a tile by their listing and for this person; those for some come last", () => {
  const app = (id: string, enabled = true) => ({ id, enabled });
  const apps = [app("curate"), app("events"), app("off", false), app("live"), app("unknown"), app("archive")];
  const looks: Record<string, OnDesk> = { curate: { for: ["curator"] }, events: {}, off: {}, live: { desk: false }, archive: {} };
  expect(tiledIds(apps, looks, undefined)).toEqual(["events", "archive"]);
  expect(tiledIds(apps, looks, { resident: true, roles: new Set(["curator"]) })).toEqual(["events", "archive", "curate"]);
  expect(tiledIds(apps, looks, { resident: true, roles: new Set(["curator"]) }, new Set(["curate", "events", "archive"]))).toEqual([
    "curate",
    "events",
    "archive",
  ]);
  expect(tiledIds([], looks, undefined)).toEqual([]);
});

test("the desktop's pages hold every tile once in the order given, none over a page's size and none empty", () => {
  const cases: readonly (readonly [number, number])[] = [
    [0, 20],
    [1, 20],
    [20, 20],
    [21, 20],
    [45, 20],
    [7, 3],
  ];
  for (const [count, perPage] of cases) {
    const tiles = Array.from({ length: count }, (_, i) => i);
    const pages = pagesOf(tiles, perPage);
    expect(pages.flat()).toEqual(tiles);
    expect(pages.every((page) => page.length > 0 && page.length <= perPage)).toBe(true);
  }
});

test("a place covers its columns and rows of the grid, and a page is filled by cells: a tile that does not fit begins the next page", () => {
  expect((["icon", "small", "medium", "large"] as const).map(spansOf)).toEqual([
    [1, 1],
    [2, 2],
    [4, 2],
    [4, 4],
  ]);
  const sizes = [8, 4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  expect(pagesOf(sizes, 24, (n) => n).map((page) => page.length)).toEqual([11, 1]);
  expect(pagesOf([16, 16, 1], 24, (n) => n)).toEqual([[16], [16, 1]]);
  expect(pagesOf([99, 1], 24, (n) => n)).toEqual([[99], [1]]);
  expect(pagesOf([0, 1, 1], 2, (n) => n)).toEqual([[0, 1], [1]]);
});

test("on a computer a widget covers its cells of a page of four by three: small one, medium two, large two by two, wide three, row four", () => {
  expect((["small", "medium", "large", "wide", "row"] as const).map(wideSpansOf)).toEqual([
    [1, 1],
    [2, 1],
    [2, 2],
    [3, 1],
    [4, 1],
  ]);
  expect(SHELF_GRID).toMatchObject({ columns: 4, rows: 3, dense: true });
});
