import { type CityView, checkUnit, eventSpaceStatus } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { solaBoardUnit, solaLayerUnit } from "../src/units.ts";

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

test("solaBoardUnit is order-invariant and ignores unrelated records", () => {
  const unit = solaBoardUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(2, "sola/bind", "bind", { group: "g1", on: true }),
      rec(3, "sola/pick", `${ALICE}~e1`, { send: true }),
    ],
    [rec(4, "other/type", "x", { ok: true }), rec(5, "sola/bind", "bind", { group: "g2", on: false }, "did:zu:other")],
  );
  expect(res.binds).toHaveLength(1);
  expect(res.picks).toHaveLength(1);
});

test("solaLayerUnit is order-invariant and folds all sola/* records", () => {
  const unit = solaLayerUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(2, "sola/bind", "bind", { group: "g1", on: true }),
      rec(3, "sola/rule", "rule", { policy: "auto", kind: "other", venues: [] }),
      rec(4, "sola/pick", `${ALICE}~e1`, { send: true }),
    ],
    [rec(5, "other/type", "x", { ok: true })],
  );
  expect(res.binds).toHaveLength(1);
  expect(res.rules).toHaveLength(1);
  expect(res.picks).toHaveLength(1);
});

test("solaLayerUnit reads the city's spaces: an event's space standing is the newest office review, in any order", () => {
  const view: CityView = {
    did: CITY,
    label: "City",
    me: ALICE,
    resident: true,
    roles: ["coordinator"],
    residents: [ALICE],
    holders: { coordinator: [ALICE], curator: [], inviter: [] },
    loaded: true,
  };
  const unit = solaLayerUnit(CITY);
  const spaceOf = {
    ...unit,
    view: (state: ReturnType<typeof unit.init>) => eventSpaceStatus(unit.view(state).spaces(view), `${ALICE}~e1`) ?? null,
  };
  const slot = { space: "room", start: 2000, end: 3000 };
  const got = checkUnit(spaceOf, [
    rec(1, "space/item", "room", { name: "Hall", rule: "review" }),
    rec(2, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
    rec(3, "space/review", `ev:${ALICE}~e1`, { ok: true, ...slot }),
    rec(4, "space/review", `ev:${ALICE}~e1`, { ok: false, why: "closed", ...slot }),
  ]);
  expect(got).toMatchObject({ spaceId: "room", rule: "review", standing: "no", why: "closed" });
});
