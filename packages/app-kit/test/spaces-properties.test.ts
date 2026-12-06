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
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 3, 10);

const city: CityView = {
  did: CITY,
  me: HOST,
  label: "Test city",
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

const happening = (host: string, standing: Happening["standing"], over: Partial<EventBody>): Happening => ({
  ref: `${host}~e1`,
  host,
  key: "e1",
  at: 100,
  body: { title: "Reading circle", start: START, end: START + HOUR, place: "", about: "", space: "room", ...over },
  standing,
  why: undefined,
  joined: [],
  seen: [],
});

const ruleArb = fc.constantFrom<SpaceItemBody["rule"]>("review", "direct", "open");
const standingArb = fc.constantFrom<Happening["standing"]>("on", "pending");
const hostArb = fc.constantFrom(HOST, COORD, CITY);
const reviewArb = fc.constantFrom<"none" | "ok" | "no">("none", "ok", "no");

const statusOf = (
  rule: SpaceItemBody["rule"],
  screened: boolean,
  host: string,
  standing: Happening["standing"],
  imported: boolean,
  said: "none" | "ok" | "no",
) => {
  const room = item<SpaceItemBody>(COORD, "room", 10, { name: "Room", rule, ...(screened ? { screenForm: "space-screen" } : {}) });
  const event = happening(host, standing, imported ? { src: { from: "sola", id: "42" } } : {});
  const slot = { space: "room", start: START, end: START + HOUR };
  const reviews = said === "none" ? [] : [item<SpaceReviewBody>(COORD, `ev:${event.ref}`, 200, { ok: said === "ok", ...slot })];
  return eventSpaceStatus(foldSpaces(city, { items: [room], holds: [], reviews, events: [event] }), event.ref);
};

describe("where an event's managed space stands", () => {
  test("an event on a space with a screening form waits until an officer reviews it, whoever hosts it and however the space is booked (fix e60eeda43)", () => {
    fc.assert(
      fc.property(ruleArb, hostArb, standingArb, fc.boolean(), (rule, host, standing, imported) => {
        fc.pre(!(host === CITY && imported && standing === "on"));
        expect(statusOf(rule, true, host, standing, imported, "none")?.standing).toBe("wait");
        expect(statusOf(rule, true, host, standing, imported, "ok")?.standing).toBe("ok");
      }),
      { numRuns: 100 },
    );
  });

  test("an event the city took in from Social Layer and listed holds its space at once under any rule, and an explicit review still decides (fix 2e1337d21)", () => {
    fc.assert(
      fc.property(ruleArb, fc.boolean(), reviewArb, (rule, screened, said) => {
        expect(statusOf(rule, screened, CITY, "on", true, said)?.standing).toBe(said === "no" ? "no" : "ok");
        if (rule !== "direct" || screened) {
          expect(statusOf(rule, screened, CITY, "pending", true, "none")?.standing).toBe("wait");
          expect(statusOf(rule, screened, CITY, "on", false, "none")?.standing).toBe("wait");
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe("which hold keeps a contested time", () => {
  const holdArb = fc.record({
    from: fc.nat({ max: 8 }),
    hours: fc.integer({ min: 1, max: 3 }),
    at: fc.nat({ max: 5 }),
    declined: fc.boolean(),
  });

  test("no two standing holds of a space overlap, and a hold that lost its time says so by its flag and carries no reason of its own (fix 83b8fc4a2)", () => {
    const hall = item<SpaceItemBody>(COORD, "hall", 10, { name: "Hall", rule: "direct" });
    fc.assert(
      fc.property(fc.array(holdArb, { minLength: 1, maxLength: 8 }), (seeds) => {
        const slotOf = (seed: (typeof seeds)[number]) => ({
          space: "hall",
          start: START + seed.from * HOUR,
          end: START + (seed.from + seed.hours) * HOUR,
        });
        const holds = seeds.map((seed, i) => item<SpaceHoldBody>(HOST, `h${i}`, 100 + seed.at, { ...slotOf(seed), title: `Hold ${i}` }));
        const reviews = seeds.flatMap((seed, i) =>
          seed.declined ? [item<SpaceReviewBody>(COORD, `${HOST}~h${i}`, 300, { ok: false, why: "Under repair", ...slotOf(seed) })] : [],
        );
        const folded = foldSpaces(city, { items: [hall], holds, reviews, events: [] }).holds;
        expect(folded.length).toBe(seeds.length);
        const standing = folded.filter((h) => h.standing === "ok");
        for (const a of standing) for (const b of standing) expect(a === b || a.end <= b.start || b.end <= a.start).toBe(true);
        for (const h of folded) {
          const seed = seeds[Number(h.key.slice(1))] as (typeof seeds)[number];
          if (seed.declined) expect([h.standing, h.why, h.lost]).toEqual(["no", "Under repair", undefined]);
          else if (h.standing === "no") {
            expect([h.why, h.lost]).toEqual(["", true]);
            expect(standing.some((won) => h.start < won.end && h.end > won.start)).toBe(true);
          } else expect([h.standing, h.lost]).toEqual(["ok", undefined]);
        }
      }),
      { numRuns: 200 },
    );
  });
});
