import { expect, test } from "vitest";
import { readableTimes } from "../src/model-times.ts";

test("event timestamps reach the model as dates with weekday and zone, never as raw milliseconds", () => {
  const records = {
    records: [
      {
        by: "did:zu:host",
        type: "ev/event",
        key: "test-approved",
        at: 1797503563635,
        body: { title: "测试活动-已通过", start: 1805281200000, end: 1805288400000, approveSince: 1797503563647, place: "测试地点" },
      },
    ],
  };
  expect(readableTimes(records)).toEqual({
    records: [
      {
        by: "did:zu:host",
        type: "ev/event",
        key: "test-approved",
        at: "2026-12-17 (Thu) 10:32 UTC",
        body: {
          title: "测试活动-已通过",
          start: "2027-03-17 (Wed) 11:00 UTC",
          end: "2027-03-17 (Wed) 13:00 UTC",
          approveSince: "2026-12-17 (Thu) 10:32 UTC",
          place: "测试地点",
        },
      },
    ],
  });
});

test("a record's own time zone wins over UTC and applies to everything inside it", () => {
  expect(readableTimes({ tz: "Asia/Singapore", start: 1805281200000, slot: { remindAt: 1805281200000 } })).toEqual({
    tz: "Asia/Singapore",
    start: "2027-03-17 (Wed) 19:00 Asia/Singapore",
    slot: { remindAt: "2027-03-17 (Wed) 19:00 Asia/Singapore" },
  });
  expect(readableTimes({ timezone: "Not/AZone", start: 1805281200000 })).toEqual({
    timezone: "Not/AZone",
    start: "2027-03-17 (Wed) 11:00 UTC",
  });
});

test("counts, sizes, versions and out-of-range numbers stay numbers", () => {
  const value = { limit: 20, version: 3, bytes: 1805281200000, start: 12, end: 99_999_999_999_999, total: 4, items: [1, 2] };
  expect(readableTimes(value)).toEqual(value);
  expect(readableTimes("text")).toBe("text");
  expect(readableTimes(null)).toBeNull();
});
