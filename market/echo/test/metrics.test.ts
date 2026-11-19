// 回声's numbers, each by V0.2's definition (sibian-os src/lib/echo.js and
// the tally of src/lib/ev.js).

import type { EchoPoint } from "@pol/app-kit/views/echo";
import { expect, test } from "vitest";
import { by7, dayOf, points, rowOf, seatsOf, sizeOf, summary, wedgeOf, whoOf } from "../src/metrics.ts";

const START = Date.UTC(2026, 10, 17, 19, 0);
const DAY = 86_400_000;

test("the first row: sign-ups before the start, check-ins by the host, walk-ins, and the rate", () => {
  const joins = [
    { by: "a", at: START - DAY },
    { by: "b", at: START - 60_000 },
    { by: "c", at: START - 1 },
    // Signed up at the start or after: sign-ups close at the start, so it does not count.
    { by: "late", at: START },
  ];
  // Seen twice counts once; "late" and "w" had not signed up by the start: walk-ins. "b" was scanned in.
  const seats = seatsOf(START, joins, [
    { who: "a" },
    { who: "b", how: "scan" },
    { who: "a", how: "manual" },
    { who: "late" },
    { who: "w" },
  ]);
  expect(seats).toEqual({
    n: 5,
    fill: 4,
    all: 5,
    came: 4,
    walk: 2,
    scan: 1,
    manual: 3,
    registered: 3,
    // (came - walk) / registered: two of the three who signed up came.
    rate: 2 / 3,
    absent: 1,
  });
  // Nobody signed up: no rate.
  expect(seatsOf(START, [], [{ who: "w" }]).rate).toBeNull();
  // More people than seats: the row is scaled to the seats, taken in proportion.
  const many = seatsOf(
    START,
    Array.from({ length: 120 }, (_, i) => ({ by: `p${i}`, at: START - DAY })),
    Array.from({ length: 30 }, (_, i) => ({ who: `p${i}` })),
  );
  expect(many).toMatchObject({ n: 60, fill: 15, all: 120, came: 30, absent: 90, rate: 0.25 });
});

test("days are calendar days from the start day, in the viewer's zone", () => {
  expect(dayOf(START, START, 0)).toBe(0);
  expect(dayOf(START + 5 * 3_600_000, START, 0)).toBe(1);
  expect(dayOf(START - DAY, START, 0)).toBe(-1);
  // 19:00 UTC is 03:00 the next day eight hours ahead; 15:00 UTC the same day there is still the day before it.
  expect(dayOf(Date.UTC(2026, 10, 17, 15, 0), START, 480)).toBe(-1);
  expect(rowOf(null)).toBe(4);
  expect([-2, 0, 1, 3, 4, 7, 8].map(rowOf)).toEqual([0, 1, 2, 2, 3, 3, 4]);
  expect([0, 99, 100, 999, 1000].map(sizeOf)).toEqual(["s", "s", "m", "m", "l"]);
  expect(["city", "weibo", "xhs", "bili", "zhihu", "news", "unknown"].map(wedgeOf)).toEqual([
    "city",
    "posts",
    "notes",
    "video",
    "talk",
    "web",
    "posts",
  ]);
});

test("who an echo is: the coordinator's verdict over the model's; judged not about it, it is gone", () => {
  expect(whoOf({ ai: "y" })).toBe("person");
  expect(whoOf({ ai: "y", org: true })).toBe("org");
  expect(whoOf({ ai: "y", own: true })).toBe("own");
  expect(whoOf({ ai: "u" })).toBe("unsure");
  expect(whoOf({})).toBe("unsure");
  expect(whoOf({ ai: "y", human: "n" })).toBe("");
  expect(whoOf({ ai: "n", human: "y" })).toBe("person");
  const pts = points(
    { start: START },
    [{ id: "c", pf: "city", city: true, kind: "comment", at: START + DAY, ai: "y" }],
    [
      { id: "x", pf: "weibo", ai: "n", at: START },
      { id: "y", pf: "xhs", ai: "y", eng: 150, at: START + 2 * DAY },
      { id: "z", pf: "web", ai: "u" },
    ],
    0,
  );
  expect(pts.map((p) => [p.id, p.w, p.day, p.who, p.size])).toEqual([
    ["c", "city", 1, "city", "s"],
    ["y", "notes", 2, "person", "m"],
    ["z", "web", null, "unsure", "s"],
  ]);
});

test("the numbers count, never estimate: mentions, authors, platforms, engagement, views, orgs, peak, week", () => {
  const p = (x: Partial<EchoPoint> & Pick<EchoPoint, "id" | "pf" | "who">): EchoPoint => ({
    w: wedgeOf(x.pf),
    day: 0,
    size: "s",
    ...x,
  });
  const pts = [
    p({ id: "1", pf: "weibo", who: "person", author: "u1", eng: 10, views: 100, day: 0 }),
    p({ id: "2", pf: "weibo", who: "person", author: "u1", eng: 30, day: 2 }),
    p({ id: "3", pf: "xhs", who: "org", author: "Daily", eng: 60, views: 50, day: 2 }),
    p({ id: "4", pf: "web", who: "person", eng: 0, day: 10 }),
    p({ id: "5", pf: "weibo", who: "own", eng: 500, day: 0 }),
    p({ id: "6", pf: "web", who: "unsure", day: null }),
    p({ id: "7", pf: "city", who: "city", kind: "connect", day: 1 }),
    p({ id: "8", pf: "city", who: "city", kind: "set", day: 3 }),
  ];
  const s = summary(pts);
  expect(s).toMatchObject({
    // The host's own posts, the unsure and the city's are not mentions.
    items: 4,
    // Per platform and author; one with no author is its own.
    authors: 3,
    platforms: 3,
    eng: 100,
    views: 150,
    viewsN: 2,
    orgs: ["Daily"],
    week: 3 / 4,
    own: 1,
    unsure: 1,
    city: 2,
    connects: 1,
    comments: 0,
    sets: 1,
    share: 0.6,
    peakDay: 2,
    topWedge: "posts",
    upTo: 10,
  });
  expect(s.loudest?.id).toBe("3");
  // As of day 7: the one on day 10 is not counted yet.
  expect(by7(pts)).toMatchObject({ items: 3, eng: 100 });
  expect(summary([])).toMatchObject({ items: 0, week: 0, share: 0, loudest: null, peakDay: null, topWedge: null, upTo: 0 });
});
