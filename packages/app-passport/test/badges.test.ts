// 纪念章 from check-ins: a host's ev/seen of the person on an event on the
// city's calendar is a keepsake; a check-in by someone not hosting, one taken
// back, and an event not on the calendar are not.

import type { EventBody, HostsBody, Item, SeenBody } from "@pol/app-kit";
import { expect, test } from "vitest";
import { badgesOf, type EventRecords, stampDate } from "../src/badges.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const [ADA, BOB, CY, MAL] = ["did:zu:ada", "did:zu:bob", "did:zu:cy", "did:zu:mal"];
const REVIEWERS = new Set([ADA]);
const DAY = Date.UTC(2026, 8, 15, 10);

let n = 0;
const item = <T>(by: string, key: string, body: T, at = DAY - 1000): Item<T> => ({
  cid: `c${n++}`,
  by,
  key,
  at,
  to: CITY,
  body,
  pending: false,
});
const event = (by: string, key: string, title: string, start = DAY): Item<EventBody> =>
  item(by, key, { title, start, end: start + 3_600_000, place: "图书馆", about: "", tz: "Asia/Shanghai" });
const seen = (by: string, ev: string, who: string, at: number, undo = false): Item<SeenBody> =>
  item(by, `${ev.split("~")[1]}~${who}`, { who, event: ev, how: "scan", ...(undo ? { undo: true } : {}) }, at);
const none = { edits: [] as Item<EventBody>[], hosts: [] as Item<HostsBody>[], reviews: [] };

test("a host's check-in on an event on the calendar is a keepsake, with the event's day", () => {
  const recs: EventRecords = {
    ...none,
    // Ada is a coordinator: her event needs no review.
    events: [event(ADA, "talk", "读书会：城邦")],
    seen: [seen(ADA, `${ADA}~talk`, BOB, DAY + 60_000)],
  };
  const [b, ...rest] = badgesOf(BOB, CITY, REVIEWERS, recs);
  expect(rest).toEqual([]);
  expect(b).toMatchObject({ event: `${ADA}~talk`, city: CITY, title: "读书会：城邦", by: ADA, at: DAY + 60_000, frame: "stamp" });
  expect(stampDate(b as NonNullable<typeof b>)).toBe("2026.09.15");
  // Someone else was not checked in.
  expect(badgesOf(CY, CITY, REVIEWERS, recs)).toEqual([]);
});

test("a check-in by someone not hosting, one taken back, or on an event not on the calendar is none", () => {
  const recs: EventRecords = {
    ...none,
    events: [event(ADA, "talk", "a"), event(CY, "walk", "b"), event(CY, "swim", "c")],
    seen: [
      // Mallory checks Bob in at Ada's event: she does not host it.
      seen(MAL, `${ADA}~talk`, BOB, DAY + 1),
      // Cy hosts the walk, which a reviewer let onto the calendar, but takes the check-in back.
      seen(CY, `${CY}~walk`, BOB, DAY + 2),
      seen(CY, `${CY}~walk`, BOB, DAY + 3, true),
      // Cy's swim was never reviewed.
      seen(CY, `${CY}~swim`, BOB, DAY + 4),
    ],
    reviews: [item(ADA, `${CY}~walk`, { ok: true })],
  };
  expect(badgesOf(BOB, CITY, REVIEWERS, recs)).toEqual([]);
  // Once the swim is reviewed, its check-in counts.
  const reviewed = { ...recs, reviews: [...recs.reviews, item(ADA, `${CY}~swim`, { ok: true })] };
  expect(badgesOf(BOB, CITY, REVIEWERS, reviewed).map((b) => b.event)).toEqual([`${CY}~swim`]);
});
