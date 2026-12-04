import { readFileSync } from "node:fs";
import { audienceOf } from "@pol/device";
import { expect, test } from "vitest";
import { SHELF_COLUMNS, SHELF_ROWS, shelvesOf, wideCellsOf } from "../src/client/wide-shelves.ts";
import { cardsOf, cellsOf, forSome, hasTile, listedApps, type OnDesk, pagesOf, tiledIds, tileFor, tileMarks } from "../src/tiles.ts";

test("an app that did not come up is marked 出错, with no count or dot", () => {
  const marks = tileMarks("活动", "did not load", { waiting: 3, label: "", unread: true });
  expect(marks).toEqual({ state: "3", note: "出错", count: undefined, dot: false, label: "活动：出错" });
});

test("what waits is a red count; the app's own line replaces the spoken count", () => {
  expect(tileMarks("策展", undefined, { waiting: 4, label: "", unread: false })).toEqual({
    state: undefined,
    note: "",
    count: "4",
    dot: false,
    label: "策展：4 项待处理",
  });
  expect(tileMarks("策展", undefined, { waiting: 33, label: "33 场待审核", unread: true })).toMatchObject({
    note: "33 场待审核",
    count: "33",
    dot: false,
    label: "策展：33 场待审核：有新消息",
  });
  expect(tileMarks("策展", undefined, { waiting: 120, label: "", unread: false }).count).toBe("99+");
});

test("an app's line is in source words with {n}; the desktop fills in the count and says it in the app's own words", () => {
  expect(tileMarks("策展", undefined, { waiting: 3, label: "{n} 场待审核", unread: false }, "curate")).toMatchObject({
    note: "3 场待审核",
    count: "3",
    label: "策展：3 场待审核",
  });
  expect(tileMarks("活动", undefined, { waiting: 2, label: "2 人待审批", unread: false }, "events").note).toBe("2 人待审批");
});

test("something unseen is a dot when nothing waits; an app that says nothing has a plain tile", () => {
  expect(tileMarks("友人", undefined, { waiting: 0, label: "", unread: true })).toMatchObject({
    count: undefined,
    dot: true,
    label: "友人：有新消息",
  });
  expect(tileMarks("友人", undefined, undefined)).toEqual({ state: undefined, note: "", count: undefined, dot: false, label: "友人" });
});

function shipped(name: string): OnDesk {
  const pkg = JSON.parse(readFileSync(new URL(`../../../../market/${name}/package.json`, import.meta.url), "utf8")) as {
    pol: { for?: unknown; desk?: unknown };
  };
  return { for: audienceOf(pkg.pol.for), desk: pkg.pol.desk !== false };
}

test("the tiles V0.2 drew only for the people who run the city follow the person's office, by what each app's package.json says", () => {
  const who = (resident: boolean, ...roles: string[]) => ({ resident, roles: new Set(roles) });
  const [events, embassy, curate, echo] = ["events", "embassy", "curate", "echo"].map(shipped) as [OnDesk, OnDesk, OnDesk, OnDesk];
  expect(tileFor(events, undefined)).toBe(true);
  expect(forSome(events)).toBe(false);
  expect(forSome(embassy)).toBe(true);
  expect(tileFor(embassy, undefined)).toBe(false);
  expect(tileFor(curate, who(true))).toBe(false);
  expect(tileFor(curate, who(true, "curator"))).toBe(true);
  expect(tileFor(curate, who(true, "coordinator"))).toBe(true);
  expect(tileFor(curate, who(true, "inviter"))).toBe(false);
  expect(tileFor(embassy, who(true, "curator"))).toBe(false);
  expect(tileFor(embassy, who(true, "coordinator"))).toBe(true);
  expect(tileFor(embassy, who(true, "inviter"))).toBe(true);
  expect(tileFor(embassy, who(false, "inviter"))).toBe(false);
  expect(forSome(echo)).toBe(false);
  expect(tileFor(echo, undefined)).toBe(true);
  expect(tileFor(echo, who(true, "inviter"))).toBe(true);
  expect(tileFor(echo, who(true, "coordinator"))).toBe(true);
  expect(tileFor({}, who(true))).toBe(true);
  expect(forSome({})).toBe(false);
});

test("the apps V0.2 kept off the desktop say so in their package.json, and have no tile here either", () => {
  expect(["live", "sola", "health"].map((name) => hasTile(shipped(name)))).toEqual([false, false, false]);
  expect(["events", "archive", "plaza"].map((name) => hasTile(shipped(name)))).toEqual([true, true, true]);
  expect(hasTile({})).toBe(true);
});

test("the apps with a tile are those turned on, known, with a tile by their listing and for this person; those for some come last", () => {
  const app = (id: string, enabled = true) => ({ id, enabled });
  const apps = [app("curate"), app("events"), app("off", false), app("live"), app("unknown"), app("archive")];
  const looks: Record<string, OnDesk> = { curate: { for: ["curator"] }, events: {}, off: {}, live: { desk: false }, archive: {} };
  expect(tiledIds(apps, looks, undefined)).toEqual(["events", "archive"]);
  expect(tiledIds(apps, looks, { resident: true, roles: new Set(["curator"]) })).toEqual(["events", "archive", "curate"]);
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

test("the library is in the order of what each app is called, and a search keeps those with it in their title or name", () => {
  const apps = [
    { title: "Plaza", name: "plaza" },
    { title: "archive", name: "archive" },
    { title: "Events", name: "events" },
  ];
  expect(listedApps(apps, "").map((app) => app.name)).toEqual(["archive", "events", "plaza"]);
  expect(listedApps(apps, "  EV ").map((app) => app.name)).toEqual(["events"]);
  expect(listedApps(apps, "a").map((app) => app.name)).toEqual(["archive", "plaza"]);
  expect(listedApps([{ title: "活动", name: "events" }], "event").map((app) => app.name)).toEqual(["events"]);
  expect(listedApps(apps, "none")).toEqual([]);
});

test("a place covers its cells of the grid, and a page is filled by cells: a card that does not fit begins the next page", () => {
  expect(["icon", "small", "medium", "large"].map((size) => cellsOf(size as Parameters<typeof cellsOf>[0]))).toEqual([1, 4, 8, 16]);
  const sizes = [8, 4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  expect(pagesOf(sizes, 24, (n) => n).map((page) => page.length)).toEqual([11, 1]);
  expect(pagesOf([16, 16, 1], 24, (n) => n)).toEqual([[16], [16, 1]]);
  expect(pagesOf([99, 1], 24, (n) => n)).toEqual([[99], [1]]);
  expect(pagesOf([0, 1, 1], 2, (n) => n)).toEqual([[0, 1], [1]]);
});

test("the cards are those of pol's own apps the desktop names, in the desktop's order whatever the apps' order", () => {
  const app = (name: string, publisher = "pol"): { name: string; publisher: string } => ({ name, publisher });
  const apps = [app("archive"), app("bulletin"), app("events"), app("plaza")];
  expect(cardsOf(apps).map(({ app: one, size }) => `${one.name}:${size}`)).toEqual(["plaza:medium", "events:small", "bulletin:small"]);
  expect(cardsOf([app("events", "did:zu:someone"), app("archive")])).toEqual([]);
  expect(cardsOf(apps)[0]?.app).toBe(apps[3]);
});

test("on a computer a card covers its cells of a page of cards: small one, medium two side by side, large two by two", () => {
  expect(wideCellsOf("small")).toBe(1);
  expect(wideCellsOf("medium")).toBe(2);
  expect(wideCellsOf("large")).toBe(4);
  expect(SHELF_COLUMNS * SHELF_ROWS).toBe(12);
});

test("a computer's pages of cards go shelf by shelf, events first, each card at its computer size; a card no rule names stays off, a shelf with no card has no page, a full one goes on over", () => {
  const card = (name: string): { app: { name: string } } => ({ app: { name } });
  const pages = (cards: readonly { app: { name: string } }[], rules?: Parameters<typeof shelvesOf>[1]): string[] =>
    shelvesOf(cards, rules).map((page) => `${page.shelf}:${page.cards.map((one) => `${one.app.name}:${one.size}`).join(",")}`);
  expect(pages([card("plaza"), card("events"), card("bulletin"), card("archive")])).toEqual([
    "events:events:large",
    "share:plaza:large",
    "city:bulletin:medium",
  ]);
  expect(pages([card("plaza")])).toEqual(["share:plaza:large"]);
  expect(pages([])).toEqual([]);
  const rules = new Map<string, { size: "small" | "large"; shelf: "city" }>(
    ["a", "b", "c", "d"].map((name) => [name, { size: "large", shelf: "city" }]),
  );
  rules.set("e", { size: "small", shelf: "city" });
  const many = ["a", "b", "c", "d"].map(card);
  expect(pages(many, rules)).toEqual(["city:a:large,b:large,c:large", "city:d:large"]);
  expect(pages([...many, card("e")], rules)).toEqual(["city:a:large,b:large,c:large", "city:d:large,e:small"]);
});
