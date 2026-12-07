import { memoryQuota, type QuotaGrant } from "@pol/svc-kit";
import fc from "fast-check";
import { expect, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const PEOPLE = ["did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb", "did:zu:dddddddddddddddddddddddd"] as const;
const DAY = 86_400_000;

const amountArb = fc.integer({ min: 0, max: 10_000 });

test("a person's limit is the base their meter's source gives them, else the coordinator's limit, else the meter's own, plus what they were granted, whoever else has a base of their own (fix 869aadc28)", () => {
  fc.assert(
    fc.property(
      amountArb,
      fc.option(amountArb, { nil: undefined }),
      fc.tuple(
        fc.option(amountArb, { nil: undefined }),
        fc.option(amountArb, { nil: undefined }),
        fc.option(amountArb, { nil: undefined }),
      ),
      fc.array(fc.record({ to: fc.constantFrom(...PEOPLE), amount: fc.integer({ min: 1, max: 500 }) }), { maxLength: 4 }),
      (perPerson, coordinator, bases, gifts) => {
        const grants: QuotaGrant[] = gifts.map((gift, i) => ({
          id: `g${i}`,
          type: "pol/grant",
          by: CITY,
          key: `k${i}`,
          at: 0,
          to: gift.to,
          service: "garden",
          meter: "records",
          amount: gift.amount,
          until: 2 * DAY,
        }));
        const quota = memoryQuota(
          () => DAY,
          () => grants,
        );
        const { meter } = quota.register({
          service: "garden",
          id: "records",
          label: "Garden storage",
          unit: "bytes",
          window: "total",
          perPerson,
          source: {
            used: () => 0,
            cityUsed: () => 0,
            people: () => [...PEOPLE],
            baseOf: (person) => bases[PEOPLE.indexOf(person as (typeof PEOPLE)[number])],
          },
        });
        if (coordinator !== undefined) quota.setLimit("garden.records", { perPerson: coordinator });
        PEOPLE.forEach((person, i) => {
          const granted = gifts.filter((gift) => gift.to === person).reduce((sum, gift) => sum + gift.amount, 0);
          expect(meter.limit(person)).toBe((bases[i] ?? coordinator ?? perPerson) + granted);
        });
      },
    ),
    { numRuns: 100 },
  );
});
