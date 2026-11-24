import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { Cats, Plans } from "../src/echo.ts";
import { echoUnit } from "../src/units.ts";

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

test("echoUnit is order-invariant and ignores unrelated records", () => {
  const unit = echoUnit(CITY, Cats, Plans);
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Forum", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(2, "echo/cat", `${ALICE}~e1`, { cat: "civic" }),
      rec(3, "arc/item", "m1", { kind: "note", title: "Note", text: "Hello", event: `${ALICE}~e1` }),
    ],
    [rec(4, "other/type", "x", { ok: true }), rec(5, "echo/cat", "y", { cat: "z" }, "did:zu:other")],
  );
  expect(res.events).toHaveLength(1);
  expect(res.cats).toHaveLength(1);
});
