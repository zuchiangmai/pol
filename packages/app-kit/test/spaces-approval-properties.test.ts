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

const item = <T>(by: string, key: string, at: number, body: T): Item<T> => ({
  cid: `cid-${by}-${key}-${at}`,
  by,
  to: CITY,
  key,
  at,
  body,
  pending: false,
});

const room = item<SpaceItemBody>(COORD, "room", 10, { name: "会议室", rule: "review" });
const hall = item<SpaceItemBody>(COORD, "hall", 10, { name: "大厅", rule: "review" });

const happening = (body: Partial<EventBody>, standing: Happening["standing"], hosts: readonly string[]): Happening => ({
  ref: EVENT,
  host: HOST,
  hosts: [...hosts],
  key: "e1",
  at: 100,
  body: { title: "读书会", start: START, end: START + HOUR, place: "", about: "", space: "room", ...body },
  standing,
  why: undefined,
  joined: [],
  seen: [],
});

const slotArb = fc.record({
  space: fc.constantFrom("room", "hall"),
  start: fc.integer({ min: 0, max: 3 }).map((hours) => START + hours * HOUR),
  length: fc.integer({ min: 1, max: 3 }).map((hours) => hours * HOUR),
});

describe("the space of an event over generated holds", () => {
  test("an approved hold naming an event approves the event's space exactly when a host of the event signed it for the event's own space and time; the event's approval never stands in for it (fix c657b8811)", () => {
    fc.assert(
      fc.property(
        slotArb,
        slotArb,
        fc.boolean(),
        fc.constantFrom(HOST, COHOST, GUEST),
        fc.boolean(),
        fc.constantFrom<Happening["standing"]>("pending", "on"),
        (eventSlot, otherSlot, sameSlot, signer, cohosted, standing) => {
          const holdSlot = sameSlot ? eventSlot : otherSlot;
          const hosts = cohosted ? [HOST, COHOST] : [HOST];
          const event = happening(
            { space: eventSlot.space, start: eventSlot.start, end: eventSlot.start + eventSlot.length },
            standing,
            hosts,
          );
          const body = { space: holdSlot.space, start: holdSlot.start, end: holdSlot.start + holdSlot.length };
          const hold = item<SpaceHoldBody>(signer, "h1", 150, { ...body, title: "读书会", ref: EVENT });
          const approval = item<SpaceReviewBody>(COORD, `${signer}~h1`, 200, { ok: true, ...body });
          const folded = foldSpaces(city, { items: [room, hall], holds: [hold], reviews: [approval], events: [event] });
          const status = eventSpaceStatus(folded, EVENT);
          const fits = holdSlot.space === eventSlot.space && holdSlot.start === eventSlot.start && holdSlot.length === eventSlot.length;
          if (hosts.includes(signer) && fits) {
            expect(status).toMatchObject({ holdId: `${signer}~h1`, standing: "ok", spaceId: eventSlot.space });
          } else {
            expect(status).toMatchObject({ holdId: `ev:${EVENT}`, standing: "wait", spaceId: eventSlot.space });
            expect(folded.holds.find((held) => held.id === `${signer}~h1`)).toMatchObject({ standing: "ok", ref: "" });
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
