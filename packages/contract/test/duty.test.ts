import { expect, expectTypeOf, test } from "vitest";
import type { DutyItem } from "../src/duty.ts";
import type { InternalRoute } from "../src/routes.ts";

test("a duty on the events home is a kind, a count and a safe route", () => {
  const duty: DutyItem = { kind: "event-review", count: 2, target: "/curate/c/inbox" };
  expectTypeOf<DutyItem["kind"]>().toEqualTypeOf<"signup" | "event-review" | "space-review">();
  expectTypeOf<DutyItem["target"]>().toEqualTypeOf<InternalRoute>();
  expect(duty.count).toBe(2);
});
