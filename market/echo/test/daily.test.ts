import { expect, test } from "vitest";
import { dailySeries } from "../src/client/lib/daily.ts";
import { deriveEchoFollowup, EMPTY_SENTIMENT } from "../src/followup.ts";
import { creatorWorksAndDualOf, foldMentionsForTarget } from "../src/metrics.ts";
import type { EchoContentItem } from "../src/model.ts";
import { CREATOR_WATCH } from "./fixtures.ts";

const day = 86_400_000;
const today = Date.UTC(2027, 0, 2);
const now = today + day / 2;
const base = deriveEchoFollowup(new Map([[CREATOR_WATCH.id, CREATOR_WATCH]]), new Map()).contents[0];
if (!base) throw new Error("Expected a creator post");
const post = (fields: Partial<EchoContentItem>): EchoContentItem => ({
  ...base,
  at: today,
  pf: "x",
  snaps: [],
  ...fields,
});
const snap = (at: number, views: number) => ({ at, views, eng: 0 });

test("published totals stack accounts by platform, distinguish zero from missing and exclude future posts", () => {
  const posts = [
    post({ key: "a", views: 10 }),
    post({ key: "b", account: "second", views: 12 }),
    post({ pf: "wx", views: 0 }),
    post({ pf: "ins", views: 8 }),
    post({ at: now + 1, views: 100 }),
  ];
  const result = dailySeries(posts, "7d", "views", false, now);
  expect(result).toHaveLength(7);
  expect(result[0]).toMatchObject({ at: today - 6 * day, total: 0 });
  expect(result.at(-1)).toMatchObject({ at: today, total: 30, partial: false });
  expect(result.at(-1)?.parts).toEqual(
    new Map([
      ["x", 22],
      ["wx", 0],
      ["ins", 8],
    ]),
  );
  expect(dailySeries([post({})], "7d", "views", false, now).every((d) => d.total === undefined)).toBe(true);
});

test("daily views use adjacent UTC closing readings including yesterday outside the selected range", () => {
  const old = post({
    at: today - 90 * day,
    snaps: [
      snap(today - 7 * day, 11),
      snap(today - 6 * day, 14),
      snap(today - day + 2, 32),
      snap(today - day, 30),
      snap(today + 1000, 36),
      snap(today, 33),
      { at: now, eng: 8 },
      snap(now + 1, 51),
    ],
  });
  const fresh = post({ pf: "wx", snaps: [snap(today, 6)] });
  const rows = dailySeries([old, fresh], "7d", "views", true, now);
  expect(rows.map((d) => d.total)).toEqual([3, undefined, undefined, undefined, undefined, undefined, 10]);
  expect(rows.at(-1)?.parts).toEqual(
    new Map([
      ["x", 4],
      ["wx", 6],
    ]),
  );
  expect(rows.at(-1)?.entries).toEqual([
    { post: fresh, value: 6 },
    { post: old, value: 4 },
  ]);
});

test("daily readings preserve a true zero and do not bridge a gap, count an initial baseline or turn a reset into zero", () => {
  const readings = post({
    at: today - 20 * day,
    snaps: [snap(today - 4 * day, 17), snap(today - 2 * day, 22), snap(today - day, 22), snap(today, 5)],
  });
  const rows = dailySeries([readings], "30d", "views", true, now);
  expect(rows).toHaveLength(30);
  expect(rows.slice(-5).map((row) => row.total)).toEqual([undefined, undefined, undefined, 0, undefined]);
  const mixed = dailySeries([readings, post({ pf: "ins", snaps: [snap(today, 2)] })], "7d", "views", true, now);
  expect(mixed.at(-1)).toMatchObject({ total: 2, partial: true });
  expect(mixed.at(-1)?.parts.has("x")).toBe(false);
});

test("all spans the publication history across years and non-view metrics follow the publication date", () => {
  const posts = [
    post({ at: today - 365 * day, saves: 4, lowSample: false, sentiment: { ...EMPTY_SENTIMENT, total: 5 } }),
    post({ at: today - 365 * day, saves: 0, lowSample: true, sentiment: { ...EMPTY_SENTIMENT, total: 2 } }),
  ];
  const history = dailySeries(posts, "all", "posts", true, now);
  expect(history).toHaveLength(366);
  expect(history[0]).toMatchObject({ at: today - 365 * day, total: 2 });
  expect(history.at(-1)).toMatchObject({ at: today, total: 0 });
  expect(dailySeries(posts, "all", "saves", true, now)[0]?.total).toBe(4);
  expect(dailySeries(posts, "all", "feedback", true, now)[0]?.total).toBe(5);
});

test("a lifetime display fallback is not a measured reading on publication day", () => {
  const ownPosts = CREATOR_WATCH.ownPosts.map((item) => ({ ...item, at: today, views: 80, snaps: [] }));
  const watch = { ...CREATOR_WATCH, confirmed: ownPosts };
  const { contents } = deriveEchoFollowup(new Map([[watch.id, watch]]), new Map());
  expect(dailySeries(contents, "7d", "views", false, now).at(-1)?.total).toBe(80);
  expect(dailySeries(contents, "7d", "views", true, now).at(-1)?.total).toBeUndefined();
});

test("undated content only contributes changes after the first reading", () => {
  const { at: _at, ...undated } = post({ snaps: [snap(today - day, 120), snap(today, 129)] });
  expect(dailySeries([undated], "all", "views", true, now).map((row) => row.total)).toEqual([undefined, 9]);
  expect(dailySeries([undated], "7d", "views", false, now).at(-1)?.total).toBeUndefined();
});

test("folded content keeps the last reported total without inventing a publication day or carrying forward a missing daily reading", () => {
  const { id, polis } = CREATOR_WATCH;
  const mentions = foldMentionsForTarget({
    cityDid: polis,
    targetId: id,
    start: null,
    zone: 0,
    ownAccounts: [],
    managers: new Set([polis]),
    judges: [],
    archivedUrls: new Set(),
    mentions: [
      {
        key: "wx:article",
        cid: `bafyrei${"a".repeat(52)}`,
        by: polis,
        to: polis,
        at: today - 3 * day,
        pending: false,
        body: {
          pf: "wx",
          of: id,
          author: "publisher",
          url: "https://mp.weixin.qq.com/s/abcde12345",
          via: "search",
          ai: "y",
          role: "own",
          snaps: [{ at: today - 3 * day, views: 40 }, { at: today - 2 * day, views: 42 }, { at: today - day }, { at: today, views: 52 }],
        },
      },
    ],
  });
  const watch = { ...CREATOR_WATCH, ...creatorWorksAndDualOf(mentions, 0), handles: [{ pf: "wx", handle: "publisher" }] };
  const { contents } = deriveEchoFollowup(new Map([[id, watch]]), new Map());
  expect(contents[0]?.views).toBe(52);
  expect(contents[0]?.snaps[2]?.views).toBe(42);
  expect(
    dailySeries(contents, "7d", "views", true, now)
      .slice(-4)
      .map((d) => d.total),
  ).toEqual([undefined, 2, undefined, undefined]);
});
