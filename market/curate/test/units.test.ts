import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { curateUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";

const rec = (n: number, type: string, key: string, body: ValueMap, to = CITY) => {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + n)}a`);
  return {
    cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by: ALICE,
      to,
      type,
      key,
      at: 1000 + n,
      prev: [],
      body: cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body,
  };
};

test("curateUnit is order-invariant and preserves review and trash history", () => {
  const unit = curateUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(2, "ev/review", `${ALICE}~e1`, { ok: true }),
      rec(3, "ev/review", `${ALICE}~e1`, { ok: false, why: "later" }),
      rec(4, "ev/trash", `${ALICE}~e1`, { on: true }),
      rec(5, "ev/places", "list", { places: ["Hall"] }),
    ],
    [rec(6, "other/type", "x", { ok: true }), rec(7, "ev/places", "list", { places: ["X"] }, "did:zu:other")],
  );
  expect(res.events).toHaveLength(1);
  expect(res.reviews).toHaveLength(1);
  expect(res.reviewLog).toHaveLength(2);
  expect(res.trashLog).toHaveLength(1);
  expect(res.places).toHaveLength(1);
});
