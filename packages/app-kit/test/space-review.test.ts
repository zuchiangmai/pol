import type { CityView } from "@pol/contract/city";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  type EventBody,
  eventSpaceStatus,
  foldSpaces,
  type Happening,
  type Item,
  type SpaceHoldBody,
  type SpaceItemBody,
  type SpaceReviewBody,
} from "../src/index.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const COHOST = "did:zu:cohost";
const EVENT = `${HOST}~e1`;
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 3, 10);

const city: CityView = {
  did: CITY,
  me: HOST,
  label: "测试城",
  loaded: true,
  resident: true,
  residents: [HOST, COORD],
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

const room = item<SpaceItemBody>(COORD, "room", 10, { name: "会议室", rule: "review" });
const hall = item<SpaceItemBody>(COORD, "hall", 10, { name: "大厅", rule: "direct" });
const open = item<SpaceItemBody>(COORD, "lawn", 10, { name: "草坪", rule: "open" });

const happening = (over: Partial<EventBody> = {}, standing: Happening["standing"] = "pending", host = HOST): Happening => ({
  ref: `${host}~e1`,
  host,
  key: "e1",
  at: 100,
  body: { title: "读书会", start: START, end: START + HOUR, place: "", about: "", space: "room", ...over },
  standing,
  why: undefined,
  joined: [],
  seen: [],
});

const review = (at: number, body: SpaceReviewBody, by = COORD, key = `ev:${EVENT}`): Item<SpaceReviewBody> =>
  item(by, key, at, body, `cid-review-${at}-${by}-${body.ok}-${body.space ?? ""}-${body.start ?? ""}`);

const statusOf = (input: { events?: Happening[]; reviews?: Item<SpaceReviewBody>[]; holds?: Item<SpaceHoldBody>[] }, ref = EVENT) =>
  eventSpaceStatus(
    foldSpaces(city, { items: [room, hall, open], holds: input.holds ?? [], reviews: input.reviews ?? [], events: input.events ?? [] }),
    ref,
  );

describe("a space approval is the space's own word, apart from the event's review", () => {
  test("an event still waiting for its review waits for a space that needs review", () => {
    expect(statusOf({ events: [happening({}, "pending")] })).toMatchObject({ holdId: `ev:${EVENT}`, standing: "wait" });
  });

  test("an approved event still waits for a space that needs review: the event's review is not the space's", () => {
    expect(statusOf({ events: [happening({}, "on")] })).toMatchObject({ holdId: `ev:${EVENT}`, spaceId: "room", standing: "wait" });
    expect(statusOf({ events: [happening({ space: "lawn" }, "on")] })).toMatchObject({ spaceId: "lawn", standing: "wait" });
  });

  test("an approved event in a space booked directly holds it", () => {
    expect(statusOf({ events: [happening({ space: "hall" }, "on")] })).toMatchObject({ spaceId: "hall", standing: "ok" });
  });

  test("a space decline wins over the event's approval", () => {
    const no = review(200, { ok: false, why: "维修中", space: "room", start: START, end: START + HOUR });
    expect(statusOf({ events: [happening({}, "on")], reviews: [no] })).toMatchObject({ standing: "no", why: "维修中" });
  });

  test("an event still waiting for its review holds a space booked directly", () => {
    expect(statusOf({ events: [happening({ space: "hall" }, "pending")] })).toMatchObject({ spaceId: "hall", standing: "ok" });
  });

  test("an open space is asked for, like a booking", () => {
    expect(statusOf({ events: [happening({ space: "lawn" })] })).toMatchObject({ spaceId: "lawn", standing: "wait" });
  });

  test("a space officer's own event needs nobody's approval", () => {
    expect(statusOf({ events: [happening({}, "pending", COORD)] }, `${COORD}~e1`)).toMatchObject({ standing: "ok" });
  });

  test("a space officer's approval stands while the event is still waiting for its review", () => {
    const ok = review(200, { ok: true, space: "room", start: START, end: START + HOUR });
    expect(statusOf({ events: [happening({}, "pending")], reviews: [ok] })).toMatchObject({ standing: "ok" });
  });
});

describe("a space approval counts for the slot it was given for", () => {
  const okA = review(200, { ok: true, space: "room", start: START, end: START + HOUR });

  test("moving the event to another time asks again, and moving it back counts the approval again", () => {
    expect(statusOf({ events: [happening()], reviews: [okA] })).toMatchObject({ standing: "ok" });
    expect(statusOf({ events: [happening({ start: START + 2 * HOUR, end: START + 3 * HOUR })], reviews: [okA] })).toMatchObject({
      standing: "wait",
    });
    expect(statusOf({ events: [happening({ end: START + 2 * HOUR })], reviews: [okA] })).toMatchObject({ standing: "wait" });
    expect(statusOf({ events: [happening()], reviews: [okA] })).toMatchObject({ standing: "ok" });
  });

  test("moving the event to another space asks that space again", () => {
    const other = item<SpaceItemBody>(COORD, "room2", 10, { name: "小会议室", rule: "review" });
    const folded = foldSpaces(city, { items: [room, other], holds: [], reviews: [okA], events: [happening({ space: "room2" })] });
    expect(eventSpaceStatus(folded, EVENT)).toMatchObject({ spaceId: "room2", standing: "wait" });
  });

  test("a decline for the old slot does not follow the event either", () => {
    const no = review(300, { ok: false, why: "维修中", space: "room", start: START, end: START + HOUR });
    const moved = statusOf({ events: [happening({ start: START + 5 * HOUR, end: START + 6 * HOUR })], reviews: [okA, no] });
    expect(moved).toMatchObject({ standing: "wait" });
    expect(moved).not.toHaveProperty("why");
  });

  test("a review that names no slot, as older devices wrote it, counts for whatever slot", () => {
    const legacy = review(200, { ok: true });
    expect(statusOf({ events: [happening({ start: START + 9 * HOUR, end: START + 10 * HOUR })], reviews: [legacy] })).toMatchObject({
      standing: "ok",
    });
  });

  test("an explicit hold's review counts only for its own slot", () => {
    const hold = item<SpaceHoldBody>(HOST, "h1", 150, { space: "room", start: START, end: START + HOUR, title: "录音", ref: EVENT });
    const id = `${HOST}~h1`;
    expect(
      statusOf({
        events: [happening()],
        holds: [hold],
        reviews: [review(200, { ok: true, space: "room", start: START, end: START + HOUR }, COORD, id)],
      }),
    ).toMatchObject({
      holdId: id,
      standing: "ok",
    });
    expect(
      statusOf({
        events: [happening()],
        holds: [hold],
        reviews: [review(200, { ok: true, space: "hall", start: START, end: START + HOUR }, COORD, id)],
      }),
    ).toMatchObject({
      standing: "wait",
    });
  });

  test("a guest's review never counts", () => {
    const forged = review(900, { ok: true, space: "room", start: START, end: START + HOUR }, GUEST);
    expect(statusOf({ events: [happening()], reviews: [forged] })).toMatchObject({ standing: "wait" });
  });
});

describe("an explicit hold stands for an event only when a host signed it for the event's current slot", () => {
  const slot = { space: "room", start: START, end: START + HOUR };
  const holdBy = (by: string, over: Partial<SpaceHoldBody> = {}, at = 150) =>
    item<SpaceHoldBody>(by, "h1", at, { ...slot, title: "读书会", ref: EVENT, ...over });
  const approve = (by: string, over: Partial<SpaceReviewBody> = {}) => review(200, { ok: true, ...slot, ...over }, COORD, `${by}~h1`);

  test("a guest's approved hold naming the event does not approve the event's space", () => {
    const status = statusOf({ events: [happening()], holds: [holdBy(GUEST)], reviews: [approve(GUEST)] });
    expect(status).toMatchObject({ holdId: `ev:${EVENT}`, standing: "wait" });
  });

  test("a guest's hold naming the event is still a booking of its own, apart from the event", () => {
    const folded = foldSpaces(city, { items: [room], holds: [holdBy(GUEST)], reviews: [approve(GUEST)], events: [happening()] });
    expect(folded.holds.find((h) => h.id === `${GUEST}~h1`)).toMatchObject({ standing: "ok", ref: "" });
    expect(folded.holds.find((h) => h.id === `ev:${EVENT}`)).toMatchObject({ standing: "wait" });
  });

  test("the host's and a current co-host's approved hold for the event's slot approve its space", () => {
    expect(statusOf({ events: [happening()], holds: [holdBy(HOST)], reviews: [approve(HOST)] })).toMatchObject({
      holdId: `${HOST}~h1`,
      standing: "ok",
    });
    const cohosted = { ...happening(), hosts: [HOST, COHOST] };
    expect(statusOf({ events: [cohosted], holds: [holdBy(COHOST)], reviews: [approve(COHOST)] })).toMatchObject({
      holdId: `${COHOST}~h1`,
      standing: "ok",
    });
    expect(statusOf({ events: [happening()], holds: [holdBy(COHOST)], reviews: [approve(COHOST)] })).toMatchObject({
      holdId: `ev:${EVENT}`,
      standing: "wait",
    });
  });

  test("a hold for an event nobody here knows stands for no event", () => {
    expect(statusOf({ holds: [holdBy(HOST)], reviews: [approve(HOST)] })).toBeUndefined();
  });

  test("rescheduling the event leaves its old approved hold behind and asks for the new slot", () => {
    const moved = happening({ start: START + 2 * HOUR, end: START + 3 * HOUR });
    expect(statusOf({ events: [moved], holds: [holdBy(HOST)], reviews: [approve(HOST)] })).toMatchObject({
      holdId: `ev:${EVENT}`,
      standing: "wait",
    });
    const otherRoom = happening({ space: "hall" });
    expect(statusOf({ events: [otherRoom], holds: [holdBy(HOST)], reviews: [approve(HOST)] })).toMatchObject({
      holdId: `ev:${EVENT}`,
      spaceId: "hall",
    });
  });

  test("a new hold for the moved slot counts once a space officer approves it", () => {
    const moved = happening({ start: START + 2 * HOUR, end: START + 3 * HOUR });
    const fresh = item<SpaceHoldBody>(HOST, "h2", 300, {
      space: "room",
      start: START + 2 * HOUR,
      end: START + 3 * HOUR,
      title: "读书会",
      ref: EVENT,
    });
    const ok = review(400, { ok: true, space: "room", start: START + 2 * HOUR, end: START + 3 * HOUR }, COORD, `${HOST}~h2`);
    expect(statusOf({ events: [moved], holds: [holdBy(HOST), fresh], reviews: [approve(HOST), ok] })).toMatchObject({
      holdId: `${HOST}~h2`,
      standing: "ok",
    });
  });

  test("holds, reviews and the event fold the same in any order", () => {
    const stale = item<SpaceHoldBody>(HOST, "h3", 170, {
      space: "room",
      start: START + HOUR,
      end: START + 2 * HOUR,
      title: "读书会",
      ref: EVENT,
    });
    const holds = [holdBy(HOST), holdBy(GUEST, {}, 160), stale];
    const reviews = [approve(HOST), approve(GUEST), review(250, { ok: false, why: "满了", ...slot }, COORD, `ev:${EVENT}`)];
    const once = foldSpaces(city, { items: [room, hall], holds, reviews, events: [happening()] });
    fc.assert(
      fc.property(
        fc.shuffledSubarray(holds, { minLength: holds.length }),
        fc.shuffledSubarray(reviews, { minLength: reviews.length }),
        (h, r) => {
          expect(foldSpaces(city, { items: [hall, room], holds: h, reviews: r, events: [happening()] }).holds).toEqual(once.holds);
        },
      ),
    );
  });
});

describe("space reviews fold the same whatever order or how often they arrive", () => {
  const slot = { space: "room", start: START, end: START + HOUR };
  const pool: Item<SpaceReviewBody>[] = [
    review(200, { ok: true, ...slot }),
    review(300, { ok: false, why: "维修中", ...slot }),
    review(300, { ok: true, ...slot }, COORD, `ev:${EVENT}`),
    review(400, { ok: true, space: "room", start: START + HOUR, end: START + 2 * HOUR }),
    review(950, { ok: true, ...slot }, GUEST),
  ];

  test("shuffled and duplicated reviews give the same holds", () => {
    const once = foldSpaces(city, { items: [room, hall], holds: [], reviews: pool, events: [happening()] });
    fc.assert(
      fc.property(fc.shuffledSubarray([...pool, ...pool], { minLength: pool.length * 2, maxLength: pool.length * 2 }), (mixed) => {
        const again = foldSpaces(city, { items: [hall, room], holds: [], reviews: mixed, events: [happening()] });
        expect(again.holds).toEqual(once.holds);
      }),
    );
  });
});
