import { checkUnit } from "@pol/app-kit";
import { Cid, INVITE_TYPE, ROLE_TYPE, sha256, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { ASK_TYPE, CARD_KEY, CARD_TYPE } from "../src/card.ts";
import { embassyUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";

const rec = (n: number, by: string, type: string, key: string, body: ValueMap | undefined, to = CITY) => {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + n)}a`);
  return {
    cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by,
      to,
      type,
      key,
      at: 1000 + n,
      prev: [],
      body: body === undefined ? null : cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body,
  };
};

test("embassyUnit is order-invariant and ignores unrelated records", () => {
  const unit = embassyUnit(CITY);
  const hash = sha256(new Uint8Array([1, 2, 3]));
  const res = checkUnit(
    unit,
    [
      rec(1, CITY, ROLE_TYPE, "r1", { who: ALICE, kind: "coordinator", ok: true }),
      rec(2, ALICE, INVITE_TYPE, "i1", { hash }),
      rec(3, ALICE, INVITE_TYPE, "i1", undefined),
      rec(4, CITY, CARD_TYPE, CARD_KEY, { name: "Polis", about: "City", listed: true }),
      rec(5, ALICE, ASK_TYPE, "a1", { about: "Updated" }),
      rec(6, CITY, "pol/keys", "ai", { by: ALICE, on: true }),
      rec(7, ALICE, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(8, ALICE, "ev/review", `${ALICE}~e1`, { ok: true }),
      // A coordinator's switch of the host's social row (zumind 0182): the city's latest one counts.
      rec(13, CITY, "pol/svc", "social", { on: true, by: ALICE }),
      rec(14, CITY, "pol/svc", "social", { on: false, by: ALICE }),
    ],
    [
      rec(9, ALICE, "other/type", "x", { ok: true }),
      rec(10, ALICE, CARD_TYPE, CARD_KEY, { name: "Fake" }),
      rec(11, ALICE, "pol/keys", "ai", { by: ALICE, on: true }),
      rec(12, CITY, ROLE_TYPE, "r2", { who: ALICE, kind: "resident", ok: true }, "did:zu:other"),
      // Signed by someone other than the city: no switch.
      rec(15, ALICE, "pol/svc", "link", { on: false, by: ALICE }),
    ],
  );
  expect(res.town.chain).toHaveLength(1);
  expect(res.invites).toHaveLength(2);
  expect(res.card.name).toBe("Polis");
  expect(res.card.asks).toHaveLength(1);
  expect(res.keyChanges).toHaveLength(1);
  expect(res.elsewhere.reviews).toHaveLength(1);
  expect([...res.switches]).toEqual([["social", { on: false, by: ALICE, at: expect.any(Number) }]]);
});

test("embassyUnit preserves join self-introduction notes order-invariantly", () => {
  const unit = embassyUnit(CITY);
  const applicant = "did:zu:bob";
  const joinRec = rec(2, applicant, ROLE_TYPE, "join-bob", { who: applicant, kind: "resident", ok: true, note: "  来自清迈共居社区  " });
  const res = checkUnit(unit, [rec(1, CITY, ROLE_TYPE, "r1", { who: ALICE, kind: "coordinator", ok: true }), joinRec], []);
  expect(res.town.notes?.get(joinRec.cid.toString())).toBe("来自清迈共居社区");
});
