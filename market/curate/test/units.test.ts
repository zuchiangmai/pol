import { checkUnit, decodePathsSnapshot, encodePathsSnapshot } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { curateFormsUnit, curateUnit } from "../src/units.ts";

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

  let state = unit.init();
  for (const r of [
    rec(1, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
    rec(2, "ev/review", `${ALICE}~e1`, { ok: true }),
    rec(5, "ev/places", "list", { places: ["Hall"] }),
  ]) {
    state = unit.apply(state, r);
  }
  const encoded = encodePathsSnapshot(state.latest);
  expect(encoded).toBeInstanceOf(Uint8Array);
  const decoded = decodePathsSnapshot(encoded as Uint8Array);
  expect(decoded).toBeDefined();
  const rehydrated = unit.view({ ...state, latest: decoded as typeof state.latest });
  expect(rehydrated.events).toEqual(unit.view(state).events);
  expect(rehydrated.places).toEqual(unit.view(state).places);
});

test("curateFormsUnit is order-invariant and ignores unrelated records", () => {
  const unit = curateFormsUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "form/entry", "app-1", {
        form: `host-apply:${CITY}`,
        target: CITY,
        answers: {
          name: "Ada",
          contact: { channel: "WhatsApp", value: "+6681" },
          background: "Workshops",
          topic: "Open governance",
        },
        at: 1001,
      }),
      rec(2, "form/review", `${ALICE}~app-1`, {
        entry: `${ALICE}~app-1`,
        status: "ok",
        note: "Confirmed",
      }),
    ],
    [
      rec(3, "other/type", "x", { ok: true }),
      rec(4, "form/entry", "other", { form: "x", target: "y", answers: {}, at: 1004 }, "did:zu:other"),
    ],
  );
  const folded = res.fold({
    did: CITY,
    label: "City",
    me: ALICE,
    resident: true,
    roles: ["curator"],
    residents: [ALICE],
    holders: { coordinator: [], curator: [ALICE], inviter: [] },
    loaded: true,
  });
  expect(folded.entries).toHaveLength(1);
  expect(folded.entries[0]?.status).toBe("ok");
});
