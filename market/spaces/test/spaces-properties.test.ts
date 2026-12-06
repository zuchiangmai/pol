import type { CityHold } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { withFrom } from "@pol/contract/routes";
import type { ReviewHoldInput } from "@pol-market/events";
import fc from "fast-check";
import { expect, test } from "vitest";
import { spaceDutyOf } from "../src/duty.ts";
import * as spacesApp from "../src/index.ts";
import type { SpacesBoard, SpacesModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const GUS = "did:zu:gus";
const NOW = Date.UTC(2026, 11, 2, 6);
const H = 3_600_000;

test("the review duty counts exactly the waiting holds whose time is not yet over, for an officer whose board is read (fix 1469e8483)", () => {
  const holdArb = fc.record({
    standing: fc.constantFrom<CityHold["standing"]>("wait", "ok", "no"),
    ends: fc.integer({ min: -3 * H, max: 3 * H }),
  });
  fc.assert(
    fc.property(fc.array(holdArb, { maxLength: 12 }), fc.boolean(), fc.boolean(), (seeds, loaded, canManage) => {
      const holds = seeds.map(
        (seed, i): CityHold => ({
          id: `${GUS}~h${i}`,
          key: `h${i}`,
          space: "room",
          start: NOW + seed.ends - H,
          end: NOW + seed.ends,
          tz: "",
          title: `Hold ${i}`,
          by: GUS,
          at: NOW - 1_000,
          standing: seed.standing,
          why: "",
          reviewBy: "",
          reviewAt: 0,
          from: "",
          ref: "",
          eventHold: false,
          pending: false,
        }),
      );
      const board: SpacesBoard = {
        loaded,
        city: null,
        me: ADA,
        canManage,
        now: NOW,
        zone: 0,
        todayFrom: NOW,
        todayTo: NOW,
        spaces: [],
        holds,
      };
      const count = seeds.filter((seed) => seed.standing === "wait" && seed.ends > 0).length;
      expect(spaceDutyOf(board)).toEqual(
        loaded && canManage && count > 0 ? { kind: "space-review", count, target: withFrom("/spaces/review", "/events") } : undefined,
      );
    }),
    { numRuns: 200 },
  );
});

test("whatever reviewHold is handed that is not a review, it answers invalid and writes nothing, never throwing (fix 1469e8483)", async () => {
  const d = start(spacesApp, { me: ADA, roles: ["coordinator"], residents: [ADA], now: NOW });
  d.office("coordinator", [ADA]);
  d.seed(ADA, { type: "space/item", key: "room", to: CITY, at: NOW - 90_000, body: { name: "Room", kind: "room", rule: "review" } });
  await d.settle();
  await fc.assert(
    fc.asyncProperty(fc.oneof(fc.constantFrom(null, undefined), fc.anything()), async (input) => {
      const out = await d.model<SpacesModel>("spaces").reviewHold(input as ReviewHoldInput);
      expect(out).toMatchObject({ ok: false, error: { code: "invalid", retryable: false } });
      expect(d.records("space/review")).toEqual([]);
    }),
    { numRuns: 200 },
  );
});
