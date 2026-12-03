import { checkUnit, decodePathsSnapshot, encodePathsSnapshot } from "@pol/app-kit";
import { reading } from "@pol/app-kit/testing";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { curateFormsUnit, curateLogUnit, curateUnit } from "../src/units.ts";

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

test("curateUnit is order-invariant and encodes its root Paths state for OPFS pre-WASM checkpoints", () => {
  const unit = curateUnit(CITY);
  const coverCid = Cid.parse(`bafyrei${"a".repeat(50)}ya`);
  const v02Cid = Cid.parse(`bafyrei${"a".repeat(50)}za`);
  const v02Input = reading({
    type: "ev/event",
    key: "as-v02-1",
    to: CITY,
    as: "old-talk",
    author: "a".repeat(64),
    from: ["old-1"],
    listed: true,
    body: { title: "Old Talk", start: 1500, end: 1800, place: "Courtyard", about: "", v02: { id: "old-1", at: 900 } },
  });
  const v02Rec = {
    cid: v02Cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by: CITY,
      to: CITY,
      type: v02Input.type,
      key: v02Input.key,
      at: 900,
      prev: [],
      body: v02Cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body: v02Input.body as ValueMap,
  };
  const sample = [
    v02Rec,
    rec(1, "ev/event", "e1", {
      title: "Demo",
      start: 2000,
      end: 3000,
      place: "Hall",
      about: "",
      coverFile: { $type: "blob", ref: coverCid, mime: "image/jpeg", size: 123 },
    }),
    rec(2, "ev/review", `${ALICE}~e1`, { ok: true }),
    rec(3, "ev/review", `${ALICE}~e1`, { ok: false, why: "later" }),
    rec(4, "ev/trash", `${ALICE}~e1`, { on: true }),
    rec(5, "ev/places", "list", { places: ["Hall"] }),
    rec(6, "ev/places", "policy", { allowVisitors: false }),
    rec(7, "ev/hosts", `${ALICE}~e1`, { hosts: [ALICE] }),
    rec(8, "ev/join", `${ALICE}~e1`, {}),
  ];
  const res = checkUnit(unit, sample, [
    rec(9, "other/type", "x", { ok: true }),
    rec(10, "ev/places", "list", { places: ["X"] }, "did:zu:other"),
  ]);
  expect(res.events).toHaveLength(2);
  expect(res.reviews).toHaveLength(1);
  expect(res.trash).toHaveLength(1);
  expect(res.places).toHaveLength(1);

  let state = unit.init();
  for (const r of sample) state = unit.apply(state, r);
  expect(state).toBeInstanceOf(Map);
  const encoded = encodePathsSnapshot(state);
  expect(encoded).toBeInstanceOf(Uint8Array);
  const decoded = decodePathsSnapshot(encoded as Uint8Array);
  expect(decoded).toBeDefined();
  const rehydrated = unit.view(decoded as typeof state);
  expect(rehydrated.events).toEqual(unit.view(state).events);
  expect(rehydrated.reviews).toEqual(unit.view(state).reviews);
  expect(rehydrated.trash).toEqual(unit.view(state).trash);
  expect(rehydrated.places).toEqual(unit.view(state).places);
});

test("curateLogUnit is order-invariant and preserves full review and trash history", () => {
  const unit = curateLogUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(2, "ev/review", `${ALICE}~e1`, { ok: true }),
      rec(3, "ev/review", `${ALICE}~e1`, { ok: false, why: "later" }),
      rec(4, "ev/trash", `${ALICE}~e1`, { on: true }),
      rec(5, "ev/trash", `${ALICE}~e1`, { on: false }),
    ],
    [
      rec(1, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(6, "ev/review", `${ALICE}~e1`, { ok: true }, "did:zu:other"),
    ],
  );
  expect(res.reviewLog).toHaveLength(2);
  expect(res.trashLog).toHaveLength(2);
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
