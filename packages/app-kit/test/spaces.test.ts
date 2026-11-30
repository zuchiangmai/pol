import type { CityView } from "@pol/contract/city";
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  type CityHold,
  calendar,
  DEFAULT_SPACE_HOLD_MS,
  type EventBody,
  foldSpaces,
  type Item,
  matchCitySpace,
  type SpaceHoldBody,
  type SpaceItemBody,
  type SpaceReviewBody,
  spaceConflict,
  type TrashBody,
} from "../src/index.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const ALICE = "did:zu:alice";
const BOB = "did:zu:bob";
const MINUTE = 60_000;
const HOUR = 3_600_000;
const BASE = Date.UTC(2026, 10, 20, 10, 0);

const city: CityView = {
  did: CITY,
  me: ALICE,
  label: "测试城",
  loaded: true,
  resident: true,
  residents: [COORD, ALICE, BOB],
  roles: [],
  holders: { coordinator: [COORD], curator: [], inviter: [] },
};

const item = <T>(by: string, key: string, at: number, body: T, cid = `cid-${by}-${key}-${at}`): Item<T> => ({
  cid,
  by,
  to: CITY,
  key,
  at,
  body,
  pending: false,
});

const eventBody = (title: string, start: number, end: number, extra: Partial<EventBody> = {}): EventBody => ({
  title,
  start,
  end,
  place: "主厅",
  about: "",
  ...extra,
});

test("DEFAULT_SPACE_HOLD_MS is 60 minutes and foldSpaces uses it when an event lacks a valid end", () => {
  expect(DEFAULT_SPACE_HOLD_MS).toBe(HOUR);
  const spaceRec = item<SpaceItemBody>(COORD, "sp-hall", BASE - HOUR, { name: "主厅", kind: "public", rule: "direct" });
  const evNoEnd = item<EventBody>(ALICE, "e1", BASE - 30 * MINUTE, eventBody("早茶", BASE, 0, { space: "sp-hall" }));
  const events = calendar(city, [evNoEnd], [], [], []);
  const folded = foldSpaces(city, { items: [spaceRec], holds: [], reviews: [], events });

  expect(folded.holds).toHaveLength(1);
  expect(folded.holds[0]).toMatchObject({
    space: "sp-hall",
    title: "早茶",
    start: BASE,
    end: BASE + HOUR,
    standing: "ok",
  });

  expect(spaceConflict(folded.holds, "sp-hall", BASE + 30 * MINUTE, BASE + 90 * MINUTE)?.title).toBe("早茶");
  expect(spaceConflict(folded.holds, "sp-hall", BASE + HOUR, BASE + 2 * HOUR)).toBeUndefined();
});

test("spaceConflict uses 60-minute fallback when end is omitted, allows head-to-tail boundaries, and ignores self", () => {
  const holds: readonly CityHold[] = [
    {
      id: "ev:did:zu:alice~e1",
      key: "e1",
      space: "sp-hall",
      start: BASE + HOUR,
      end: BASE + 2 * HOUR,
      tz: "UTC",
      title: "读书会",
      by: ALICE,
      at: BASE - HOUR,
      standing: "ok",
      why: "",
      reviewBy: "",
      reviewAt: 0,
      from: "events",
      ref: "did:zu:alice~e1",
      eventHold: true,
      pending: false,
    },
    {
      id: "did:zu:bob~h-no",
      key: "h-no",
      space: "sp-hall",
      start: BASE,
      end: BASE + HOUR,
      tz: "UTC",
      title: "已驳回预订",
      by: BOB,
      at: BASE - HOUR,
      standing: "no",
      why: "不合适",
      reviewBy: COORD,
      reviewAt: BASE - 30 * MINUTE,
      from: "",
      ref: "",
      eventHold: false,
      pending: false,
    },
  ];

  expect(spaceConflict(holds, "sp-hall", BASE, undefined)).toBeUndefined();
  expect(spaceConflict(holds, "sp-hall", BASE, null)).toBeUndefined();
  expect(spaceConflict(holds, "sp-hall", BASE + 30 * MINUTE, undefined)?.title).toBe("读书会");
  expect(spaceConflict(holds, "sp-hall", BASE + 2 * HOUR, BASE + 3 * HOUR)).toBeUndefined();
  expect(spaceConflict(holds, "sp-hall", BASE + HOUR, BASE + 2 * HOUR, { eventRef: "did:zu:alice~e1" })).toBeUndefined();
});

test("foldSpaces excludes cancelled, trashed, declined, removed, and rejected holds and ignores linked holds for excluded events", () => {
  const spaceRec = item<SpaceItemBody>(COORD, "sp-hall", BASE - 2 * HOUR, { name: "主厅", kind: "public", rule: "review" });
  const cancelledEv = item<EventBody>(
    ALICE,
    "ev-cancel",
    BASE - HOUR,
    eventBody("已取消活动", BASE, BASE + HOUR, { space: "sp-hall", state: "cancelled", cancelled: true }),
  );
  const trashedEv = item<EventBody>(
    ALICE,
    "ev-trash",
    BASE - HOUR,
    eventBody("被移除活动", BASE + HOUR, BASE + 2 * HOUR, { space: "sp-hall" }),
  );
  const declinedEv = item<EventBody>(
    BOB,
    "ev-decline",
    BASE - HOUR,
    eventBody("未过审活动", BASE + 2 * HOUR, BASE + 3 * HOUR, { space: "sp-hall" }),
  );
  const trashRec = item<TrashBody>(COORD, `${ALICE}~ev-trash`, BASE - 30 * MINUTE, { on: true });
  const declineRev = {
    cid: "rev-decline",
    by: COORD,
    to: CITY,
    key: `${BOB}~ev-decline`,
    at: BASE - 20 * MINUTE,
    body: { ok: false, why: "不合适" },
    pending: false,
  };
  const rejectedHold = item<SpaceHoldBody>(BOB, "h-rej", BASE - 40 * MINUTE, {
    space: "sp-hall",
    start: BASE + 3 * HOUR,
    end: BASE + 4 * HOUR,
    title: "被拒预订",
  });
  const rejectedHoldRev = item<SpaceReviewBody>(COORD, `${BOB}~h-rej`, BASE - 10 * MINUTE, { ok: false, why: "冲突" });
  const linkedCancelledHold = item<SpaceHoldBody>(ALICE, "h-linked-cancel", BASE - 35 * MINUTE, {
    space: "sp-hall",
    start: BASE,
    end: BASE + HOUR,
    title: "已取消活动",
    from: "events",
    ref: `${ALICE}~ev-cancel`,
  });

  const eventsWithBinned = calendar(city, [cancelledEv, trashedEv, declinedEv], [], [], [declineRev], {
    trash: [trashRec],
    keepBinned: true,
  });
  const folded = foldSpaces(city, {
    items: [spaceRec],
    holds: [rejectedHold, linkedCancelledHold],
    reviews: [rejectedHoldRev],
    events: eventsWithBinned,
  });

  expect(spaceConflict(folded.holds, "sp-hall", BASE, BASE + 4 * HOUR)).toBeUndefined();
});

test("matchCitySpace resolves enabled spaces by id or normalized exact name and skips disabled spaces", () => {
  const active = item<SpaceItemBody>(COORD, "sp-meet", BASE - 2 * HOUR, { name: "讨论室", kind: "room", rule: "direct" });
  const off = item<SpaceItemBody>(COORD, "sp-off", BASE - 2 * HOUR, { name: "旧房间", kind: "room", rule: "direct", off: true });
  const { spaces } = foldSpaces(city, { items: [active, off], holds: [], reviews: [] });

  expect(matchCitySpace(spaces, "  讨论室  ")?.id).toBe("sp-meet");
  expect(matchCitySpace(spaces, "任意名", "sp-meet")?.id).toBe("sp-meet");
  expect(matchCitySpace(spaces, "讨论室 2F")).toBeUndefined();
  expect(matchCitySpace(spaces, "旧房间")).toBeUndefined();
});

test("property: spaceConflict respects head-to-tail adjacency, self-exclusion, and foldSpaces permutation invariance", () => {
  const slotArb = fc.record({
    startOffsetMin: fc.integer({ min: 0, max: 480 }),
    durationMin: fc.integer({ min: 15, max: 180 }),
    cancelled: fc.boolean(),
    rejected: fc.boolean(),
  });
  fc.assert(
    fc.property(fc.array(slotArb, { minLength: 1, maxLength: 8 }), (specs) => {
      const spaceRec = item<SpaceItemBody>(COORD, "sp-1", BASE - 10 * HOUR, { name: "主厅", kind: "public", rule: "direct" });
      const evItems = specs.map((s, idx) =>
        item<EventBody>(
          ALICE,
          `e-${idx}`,
          BASE - 5 * HOUR + idx * 1000,
          eventBody(`E${idx}`, BASE + s.startOffsetMin * MINUTE, BASE + (s.startOffsetMin + s.durationMin) * MINUTE, {
            space: "sp-1",
            ...(s.cancelled ? { state: "cancelled", cancelled: true } : {}),
          }),
        ),
      );
      const revItems = specs
        .map((s, idx) =>
          s.rejected
            ? {
                cid: `r-${idx}`,
                by: COORD,
                to: CITY,
                key: `${ALICE}~e-${idx}`,
                at: BASE - 4 * HOUR + idx,
                body: { ok: false },
                pending: false,
              }
            : null,
        )
        .filter((x): x is NonNullable<typeof x> => x !== null);
      const eventsFwd = calendar(city, evItems, [], [], revItems);
      const eventsRev = calendar(city, [...evItems].reverse(), [], [], [...revItems].reverse());
      const f1 = foldSpaces(city, { items: [spaceRec], holds: [], reviews: [], events: eventsFwd });
      const f2 = foldSpaces(city, { items: [spaceRec], holds: [], reviews: [], events: eventsRev });
      expect(f2.holds).toEqual(f1.holds);

      for (const h of f1.holds) {
        if (h.standing !== "ok") continue;
        expect(spaceConflict(f1.holds, "sp-1", h.start, h.end, { eventRef: h.ref })).toBeUndefined();
        expect(spaceConflict(f1.holds, "sp-1", h.end, h.end + HOUR)).toSatisfy(
          (hit: CityHold | undefined) => hit === undefined || hit.id !== h.id,
        );
      }
    }),
  );
});
