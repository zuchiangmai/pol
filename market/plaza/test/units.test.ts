import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { Shows } from "../src/index.ts";
import { plazaUnit } from "../src/units.ts";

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

test("plazaUnit is order-invariant and ignores unrelated records", () => {
  const unit = plazaUnit(CITY, Shows);
  const res = checkUnit(
    unit,
    [
      rec(1, "plaza/show", `${ALICE}~ev1`, {}),
      rec(2, "ev/event", "ev1", { title: "Talk", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(3, "arc/item", "m1", { kind: "note", title: "Notes", text: "Hi", event: `${ALICE}~ev1` }),
    ],
    [rec(4, "other/type", "x", { ok: true }), rec(5, "plaza/show", "y", {}, "did:zu:other-city")],
  );
  expect(res.shows).toHaveLength(1);
});
