import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { eventsUnit } from "../src/units.ts";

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

test("eventsUnit is order-invariant and ignores unrelated records", () => {
  const unit = eventsUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Workshop", start: 2000, end: 3000, place: "Lab", about: "" }),
      rec(2, "ev/join", `${ALICE}~e1`, {}),
    ],
    [
      rec(3, "other/type", "x", { ok: true }),
      rec(4, "ev/event", "e2", { title: "Other", start: 1, end: 2, place: "", about: "" }, "did:zu:other"),
    ],
  );
  const folded = res.fold({
    did: CITY,
    label: "City",
    me: ALICE,
    resident: true,
    roles: ["coordinator"],
    residents: [ALICE],
    holders: { coordinator: [ALICE], curator: [], inviter: [] },
    loaded: true,
  });
  expect(folded.world.size).toBe(1);
});
