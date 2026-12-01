import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { liveUnit } from "../src/units.ts";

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

test("liveUnit is order-invariant and ignores unrelated records", () => {
  const unit = liveUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Session", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(2, "live/say", "s1", { event: `${ALICE}~e1`, text: "Great point" }),
      rec(3, "live/lean", `${ALICE}~s1`, {}),
      rec(7, "live/mark", `${ALICE}~s1`, { as: "dup", of: `${ALICE}~s0` }),
      rec(8, "live/mark", `${ALICE}~s9`, { as: "off" }),
      rec(6, "live/report", `${ALICE}~e1`, {
        event: `${ALICE}~e1`,
        title: "现场讨论",
        archivedAt: 4000,
        people: 1,
        says: 1,
        pack: { file: "bafkreipack", size: 64 },
      }),
    ],
    [rec(4, "other/type", "x", { ok: true }), rec(5, "live/say", "s2", { event: "x", text: "y" }, "did:zu:other")],
  );
  expect(res.says).toHaveLength(1);
  expect(res.leans).toHaveLength(1);
  expect(res.marks.map((m) => [m.key, m.body]).sort()).toEqual([
    [`${ALICE}~s1`, { as: "dup", of: `${ALICE}~s0` }],
    [`${ALICE}~s9`, { as: "off" }],
  ]);
  expect(res.reports).toHaveLength(1);
});
