import type { CityView } from "@pol/contract/city";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { calendar, type DecisionBody, type EventBody, type Item } from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUESTS = ["did:zu:ann", "did:zu:ben", "did:zu:cat", "did:zu:dan"] as const;
const EVENT = `${HOST}~e1`;

const city: CityView = {
  did: CITY,
  me: undefined,
  label: "City",
  loaded: true,
  resident: false,
  residents: [HOST, ...GUESTS],
  roles: [],
  holders: { coordinator: [], curator: [], inviter: [] },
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

const eventOf = (approve: boolean): Item<EventBody> =>
  item(HOST, "e1", 1_000, {
    title: "Tea",
    start: 100_000,
    end: 200_000,
    place: "",
    about: "",
    ...(approve ? { approve, approveSince: 0 } : {}),
  });

const joinsArb = fc
  .uniqueArray(fc.record({ who: fc.constantFrom(...GUESTS), at: fc.integer({ min: 2_000, max: 9_000 }) }), {
    maxLength: 6,
    selector: (join) => join.at,
  })
  .map((joins) => joins.map(({ who, at }) => item<object>(who, EVENT, at, {})));

const decisionsArb = fc
  .uniqueArray(fc.record({ who: fc.constantFrom(...GUESTS), at: fc.integer({ min: 2_000, max: 9_000 }), ok: fc.boolean() }), {
    maxLength: 6,
    selector: (decision) => decision.at,
  })
  .map((decisions) => decisions.map(({ who, at, ok }) => item<DecisionBody>(HOST, `${EVENT}~${who}`, at, { event: EVENT, who, ok })));

describe("who a calendar event says signed up", () => {
  test("everyone who said they are coming is listed once in the order they said so, whatever the hosts decided, and the approved are kept apart (fix d16813078)", () => {
    fc.assert(
      fc.property(joinsArb, decisionsArb, fc.boolean(), (joins, decisions, approve) => {
        const said = [...new Set([...joins].sort((a, b) => a.at - b.at).map((join) => join.by))];
        const [plain] = calendar(city, [eventOf(approve)], joins, [], []);
        const [decided] = calendar(city, [eventOf(approve)], joins, [], [], { decisions });
        expect(plain?.joined).toEqual(said);
        expect(plain?.approved).toBeUndefined();
        expect(decided?.joined).toEqual(said);
        const last = new Map([...decisions].sort((a, b) => a.at - b.at).map((d) => [d.body.who, d.body.ok]));
        const approved = decided?.approved ?? [];
        expect(approved.filter((who) => !said.includes(who))).toEqual([]);
        expect(approved.filter((who) => last.get(who) === false)).toEqual([]);
        expect(said.filter((who) => last.get(who) === true && !approved.includes(who))).toEqual([]);
        if (!approve) expect(said.filter((who) => last.get(who) !== false && !approved.includes(who))).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });
});
