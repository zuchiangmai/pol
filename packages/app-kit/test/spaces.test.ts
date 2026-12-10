import type { CityView } from "@pol/contract/city";
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  type AppContext,
  buildDaySchedule,
  type CityHold,
  calendar,
  DEFAULT_SPACE_HOLD_MS,
  defaultSpaceScreenDef,
  type EventBody,
  findSpaceConflict,
  foldSpaces,
  type Item,
  isPodcastSpace,
  matchCitySpace,
  PAGE_SERVICES,
  podcastSpacesOf,
  type SpaceHoldBody,
  type SpaceItemBody,
  type SpaceReviewBody,
  spaceCategoryOf,
  spaceConflict,
  submitScreenedSpaceHold,
  type TrashBody,
} from "../src/index.ts";
import { start } from "../src/testing.ts";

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

test("screenForm and screened holds enter wait even for officers, release slot on rejection, and filter podcast spaces", () => {
  const pod = item<SpaceItemBody>(COORD, "sp-pod", BASE - 3 * HOUR, {
    name: "二楼静音室",
    kind: "room",
    rule: "direct",
    screenForm: "space-screen:podcast",
  });
  const namedPod = item<SpaceItemBody>(COORD, "sp-name", BASE - 3 * HOUR, {
    name: "播客室",
    kind: "room",
    rule: "review",
  });
  const booth = item<SpaceItemBody>(COORD, "sp-booth", BASE - 3 * HOUR, {
    name: "电话亭",
    kind: "room",
    rule: "direct",
  });

  const holdByOfficer = item<SpaceHoldBody>(COORD, "h-coord", BASE - 2 * HOUR, {
    space: "sp-pod",
    start: BASE,
    end: BASE + HOUR,
    title: "E01 对谈",
    from: "podcast",
    screen: true,
  });
  const holdByMember = item<SpaceHoldBody>(ALICE, "h-alice", BASE - 2 * HOUR, {
    space: "sp-name",
    start: BASE + 2 * HOUR,
    end: BASE + 3 * HOUR,
    title: "E02 对谈",
    from: "podcast",
    screen: true,
  });

  const initial = foldSpaces(city, {
    items: [pod, namedPod, booth],
    holds: [holdByOfficer, holdByMember],
    reviews: [],
  });
  const podSpace = initial.spaces.find((s) => s.id === "sp-pod");
  expect(podSpace && isPodcastSpace(podSpace)).toBe(true);
  expect(podcastSpacesOf(initial.spaces).map((s) => s.id)).toEqual(["sp-name", "sp-pod"]);
  expect(initial.holds.map((h) => [h.id, h.standing, h.screen])).toEqual([
    [`${COORD}~h-coord`, "wait", true],
    [`${ALICE}~h-alice`, "wait", true],
  ]);
  expect(spaceConflict(initial.holds, "sp-pod", BASE, BASE + HOUR)).toBeUndefined();

  const approved = foldSpaces(city, {
    items: [pod, namedPod, booth],
    holds: [holdByOfficer, holdByMember],
    reviews: [item<SpaceReviewBody>(COORD, `${COORD}~h-coord`, BASE - HOUR, { ok: true })],
  });
  expect(approved.holds.find((h) => h.id === `${COORD}~h-coord`)?.standing).toBe("ok");
  expect(spaceConflict(approved.holds, "sp-pod", BASE + 15 * MINUTE, BASE + 45 * MINUTE)?.id).toBe(`${COORD}~h-coord`);

  const rejected = foldSpaces(city, {
    items: [pod, namedPod, booth],
    holds: [holdByOfficer, holdByMember],
    reviews: [item<SpaceReviewBody>(COORD, `${COORD}~h-coord`, BASE - HOUR, { ok: false, why: "嘉宾信息不全" })],
  });
  expect(rejected.holds.find((h) => h.id === `${COORD}~h-coord`)).toMatchObject({
    standing: "no",
    why: "嘉宾信息不全",
  });
  expect(spaceConflict(rejected.holds, "sp-pod", BASE, BASE + HOUR)).toBeUndefined();

  const sched = buildDaySchedule(podSpace, approved.holds, BASE, BASE + HOUR, 420);
  expect(sched?.items).toHaveLength(1);
  expect(findSpaceConflict((s) => s, approved.holds, podSpace, [{ start: BASE, end: BASE + HOUR }], 420)?.hold.id).toBe(`${COORD}~h-coord`);
});

test("submitScreenedSpaceHold validates before writing, rolls back SpaceHolds if form/entry fails, and writes atomically offline", async () => {
  const noEntryGrantApp = {
    name: "probe-no-form-grant",
    inject: { required: [...PAGE_SERVICES] } as const,
    grants: { keys: { types: ["space/hold"] } },
    apply(_ctx: AppContext<(typeof PAGE_SERVICES)[number]>) {},
  };
  const badDev = start(noEntryGrantApp, { me: ALICE, city: CITY, now: BASE, offline: true });
  const badStore = badDev.ctx.store;
  const sp = foldSpaces(city, {
    items: [item<SpaceItemBody>(COORD, "sp-pod", BASE - HOUR, { name: "播客室", kind: "room", rule: "review" })],
    holds: [],
    reviews: [],
  }).spaces[0];
  if (!sp) throw new Error("missing space");

  await expect(
    submitScreenedSpaceHold(badStore, {
      city: CITY,
      space: sp,
      holds: [],
      start: BASE + HOUR,
      end: BASE + 2 * HOUR,
      title: "试录",
      from: "podcast",
      now: BASE,
      def: defaultSpaceScreenDef(),
      answers: { topic: "主题", background: "背景" },
    }),
  ).rejects.toThrow();
  expect(badDev.records("space/hold")).toHaveLength(0);
  expect(badDev.records("form/entry")).toHaveLength(0);
  badDev.dispose();

  const fullApp = {
    name: "probe-full",
    inject: { required: [...PAGE_SERVICES] } as const,
    grants: { keys: { types: ["space/hold", "form/entry"] } },
    apply(_ctx: AppContext<(typeof PAGE_SERVICES)[number]>) {},
  };
  const okDev = start(fullApp, { me: ALICE, city: CITY, now: BASE, offline: true, hangHost: true });
  const okStore = okDev.ctx.store;

  await expect(
    submitScreenedSpaceHold(okStore, {
      city: CITY,
      space: sp,
      holds: [],
      start: BASE + HOUR,
      end: BASE + 2 * HOUR,
      title: "缺项",
      from: "podcast",
      now: BASE,
      def: defaultSpaceScreenDef(),
      answers: { topic: "只有主题" },
    }),
  ).rejects.toThrow();
  expect(okDev.records("space/hold")).toHaveLength(0);

  const res = await submitScreenedSpaceHold(okStore, {
    city: CITY,
    space: sp,
    holds: [],
    start: BASE + HOUR,
    end: BASE + 2 * HOUR,
    title: "E13 对谈录制",
    from: "podcast",
    now: BASE,
    def: defaultSpaceScreenDef(),
    answers: {
      topic: "去中心化播客工具",
      background: "两位主理人与一名声学工程师",
      outline: "https://example.org/outline",
      equipment: "3 支动圈麦",
    },
  });

  const holds = okDev.records("space/hold");
  const entries = okDev.records("form/entry");
  expect(holds).toHaveLength(1);
  expect(entries).toHaveLength(1);
  expect(holds[0]?.pending).toBe(true);
  expect(entries[0]?.pending).toBe(true);
  expect(holds[0]?.body).toMatchObject({ space: "sp-pod", title: "E13 对谈录制", from: "podcast", screen: true });
  expect(entries[0]?.body).toMatchObject({
    form: "space-screen:podcast",
    target: res.holdId,
    ref: res.holdId,
  });
  okDev.dispose();
});

test("an event the city took in from Social Layer and listed holds a review space at once; one a resident made, or one not yet listed, waits", () => {
  const hall = item<SpaceItemBody>(COORD, "sp-hall", BASE - HOUR, { name: "主厅", kind: "room", rule: "review" });
  const src = { from: "sola", id: "201", gid: "77" };
  const [taken, mine] = calendar(
    city,
    [
      item<EventBody>(CITY, "sola-201", BASE - HOUR, eventBody("导入的", BASE, BASE + HOUR, { space: "sp-hall", src })),
      item<EventBody>(ALICE, "e-mine", BASE - HOUR, eventBody("自己办的", BASE + 2 * HOUR, BASE + 3 * HOUR, { space: "sp-hall" })),
    ],
    [],
    [],
    [],
  ).sort((a, b) => a.body.start - b.body.start);
  if (!taken || !mine) throw new Error("both events should be on the calendar");
  const standingOf = (events: (typeof taken)[]) =>
    foldSpaces(city, { items: [hall], holds: [], reviews: [], events }).holds.map((h) => [h.title, h.standing]);
  expect(
    standingOf([
      { ...taken, standing: "on" },
      { ...mine, standing: "on" },
    ]),
  ).toEqual([
    ["导入的", "ok"],
    ["自己办的", "wait"],
  ]);
  expect(standingOf([{ ...taken, standing: "pending" }])).toEqual([["导入的", "wait"]]);
  const { src: _, ...bare } = taken.body;
  expect(standingOf([{ ...taken, standing: "on", body: bare }])).toEqual([["导入的", "wait"]]);
});

test("an event on a space with a screening form waits for review like a booking does, even an officer's; one the city took in from Social Layer still holds it at once", () => {
  const pod = item<SpaceItemBody>(COORD, "sp-pod", BASE - HOUR, {
    name: "二楼静音室",
    kind: "room",
    rule: "direct",
    screenForm: "space-screen:podcast",
  });
  const src = { from: "sola", id: "202", gid: "77" };
  const [own, coord, taken] = calendar(
    city,
    [
      item<EventBody>(ALICE, "e-alice", BASE - HOUR, eventBody("成员办的", BASE, BASE + HOUR, { space: "sp-pod" })),
      item<EventBody>(COORD, "e-coord", BASE - HOUR, eventBody("管理员办的", BASE + 2 * HOUR, BASE + 3 * HOUR, { space: "sp-pod" })),
      item<EventBody>(CITY, "sola-202", BASE - HOUR, eventBody("导入的", BASE + 4 * HOUR, BASE + 5 * HOUR, { space: "sp-pod", src })),
    ],
    [],
    [],
    [],
  ).sort((a, b) => a.body.start - b.body.start);
  if (!own || !coord || !taken) throw new Error("all three events should be on the calendar");
  const events = [own, coord, taken].map((e) => ({ ...e, standing: "on" as const }));
  expect(foldSpaces(city, { items: [pod], holds: [], reviews: [], events }).holds.map((h) => [h.title, h.standing])).toEqual([
    ["成员办的", "wait"],
    ["管理员办的", "wait"],
    ["导入的", "ok"],
  ]);
});

test("spaceCategoryOf classifies event spaces and libraries as venue rather than commons", () => {
  expect(spaceCategoryOf({ name: "Zuzalu Library Event Space - 3rd Floor, Building F", kind: "public", about: "" })).toBe("venue");
  expect(spaceCategoryOf({ name: "4Seas Main Event Space - 1st Floor", kind: "public", about: "" })).toBe("venue");
  expect(spaceCategoryOf({ name: "4Seas Conference Room - 3rd Floor", kind: "room", about: "" })).toBe("meeting");
  expect(spaceCategoryOf({ name: "Open Coworking Lounge", kind: "public", about: "" })).toBe("commons");
});

test("foldSpaces matches event-linked holds signed by a settled personDid when event hosts still carry did:seat", () => {
  const seatDid = "did:seat:visa-space-1";
  const settledAlice = "did:zu:settled-space-alice";
  const settledCity: CityView = {
    ...city,
    residents: [...city.residents, settledAlice],
    seatDids: { [seatDid]: settledAlice },
  };
  const spaceRec = item<SpaceItemBody>(COORD, "sp-hall", BASE - HOUR, { name: "主厅", kind: "public", rule: "direct" });
  const ev = calendar(
    city,
    [item<EventBody>(ALICE, "e-seat-host", BASE - HOUR, eventBody("Co-hosted Talk", BASE, BASE + HOUR, { space: "sp-hall" }))],
    [],
    [],
    [],
  )[0];
  if (!ev) throw new Error("expected calendar event");
  const evWithSeatHost = { ...ev, hosts: [ALICE, seatDid] };
  const holdBySettled = item<SpaceHoldBody>(settledAlice, "h-linked", BASE - 30 * MINUTE, {
    space: "sp-hall",
    start: BASE,
    end: BASE + HOUR,
    title: "Co-hosted Talk",
    ref: ev.ref,
  });
  const folded = foldSpaces(settledCity, {
    items: [spaceRec],
    holds: [holdBySettled],
    reviews: [],
    events: [evWithSeatHost],
  });
  expect(folded.holds).toHaveLength(1);
  expect(folded.holds[0]).toMatchObject({
    id: `${settledAlice}~h-linked`,
    ref: ev.ref,
    eventHold: false,
  });
});
