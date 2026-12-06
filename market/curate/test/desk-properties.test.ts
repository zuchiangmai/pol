import { start } from "@pol/app-kit/testing";
import type { Role } from "@pol/zu";
import type { ReviewEventInput } from "@pol-market/events";
import fc from "fast-check";
import { expect, test } from "vitest";
import * as curate from "../src/index.ts";
import { type CurateEvent, type CurateModel, WHY_MAX } from "../src/model.ts";

const CITY = "did:zu:city";
const CO = "did:zu:co";
const CUR = "did:zu:cur";
const BOB = "did:zu:bob";
const VIS = "did:zu:vis";
const NOW = Date.UTC(2026, 11, 2, 6);
const H = 3_600_000;
const REF = `${VIS}~tea`;

type Device = ReturnType<typeof start>;

function device(me: string, roles: readonly Role[]): Device {
  const d = start(curate, { me, roles, residents: [CO, CUR, BOB], now: NOW });
  d.office("coordinator", [CO]);
  d.office("curator", [CUR]);
  d.seed(CO, { type: "ev/places", key: "policy", to: CITY, at: NOW - 90_000, body: { allowVisitors: false } });
  d.seed(VIS, {
    type: "ev/event",
    key: "tea",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "Visitor tea", start: NOW + 24 * H, end: NOW + 26 * H, place: "Yard", about: "" },
  });
  return d;
}

const modelOf = (d: Device): CurateModel => d.model<CurateModel>("curate");
const reviewsOf = (d: Device) => d.records("ev/review").map((r) => [r.header.key, r.header.to, r.body]);

test("whatever reviewEvent is handed that is not a review, it answers invalid and writes nothing, never throwing (fix 4f3a5e262)", async () => {
  const d = device(CUR, ["curator"]);
  await d.settle();
  await fc.assert(
    fc.asyncProperty(fc.oneof(fc.constantFrom(null, undefined), fc.anything()), async (input) => {
      const out = await modelOf(d).reviewEvent(input as ReviewEventInput);
      expect(out).toMatchObject({ ok: false, error: { code: "invalid", retryable: false } });
      expect(reviewsOf(d)).toEqual([]);
    }),
    { numRuns: 200 },
  );
});

test("the inbox's bulk decline writes the very review reviewEvent writes for the same reason, and is refused for the same people (fix 2018bbe8d)", async () => {
  const reviewer = device(CUR, ["curator"]);
  await reviewer.settle();
  const event = modelOf(reviewer).sources.curate.getSnapshot().world.get(REF) as CurateEvent;
  const whoArb = fc.constantFrom<readonly [string, readonly Role[]]>([CO, ["coordinator"]], [CUR, ["curator"]], [BOB, []], [VIS, []]);
  const reasonArb = fc
    .string({ unit: fc.constantFrom("a", "b", " ", "\n", "\t", "\u0000", "\u0007", "\u001f", "\u007f"), minLength: 1, maxLength: 40 })
    .map((noise) => `${noise}why${noise}`);
  await fc.assert(
    fc.asyncProperty(whoArb, reasonArb, async ([me, roles], reason) => {
      const one = device(me, roles);
      const many = device(me, roles);
      await Promise.all([one.settle(), many.settle()]);
      const single = await modelOf(one).reviewEvent({ key: { city: CITY, event: REF }, decision: "decline", reason });
      const bulk = await modelOf(many)
        .decline([event], reason)
        .then(
          (ok) => ok,
          () => false,
        );
      expect(bulk).toBe(single.ok);
      expect(single.ok).toBe(roles.length > 0);
      expect(reviewsOf(many)).toEqual(reviewsOf(one));
      for (const [, , body] of reviewsOf(many)) expect((body as { why: string }).why.length).toBeLessThanOrEqual(WHY_MAX);
    }),
    { numRuns: 25 },
  );
});
