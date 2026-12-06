import { checkUnit, decodePathsSnapshot, encodePathsSnapshot, GARDEN_REVOKE_TYPE } from "@pol/app-kit";
import { grantKey, SOCIAL_GRANT_TYPE } from "@pol/contract/svc/social";
import { Cid, INVITE_TYPE, ROLE_TYPE, sha256, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { ASK_TYPE, CARD_KEY, CARD_TYPE } from "../src/card.ts";
import { embassyUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";
const BOB = "did:zu:bob";

const rec = (n: number, by: string, type: string, key: string, body: ValueMap | undefined, to = CITY, prev: readonly Cid[] = []) => {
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
      prev: [...prev],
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
      rec(13, CITY, "pol/svc", "social", { on: true, by: ALICE }),
      rec(14, CITY, "pol/svc", "social", { on: false, by: ALICE }),
    ],
    [
      rec(9, ALICE, "other/type", "x", { ok: true }),
      rec(10, ALICE, CARD_TYPE, CARD_KEY, { name: "Fake" }),
      rec(11, ALICE, "pol/keys", "ai", { by: ALICE, on: true }),
      rec(12, CITY, ROLE_TYPE, "r2", { who: ALICE, kind: "resident", ok: true }, "did:zu:other"),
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

  let state = unit.init();
  for (const r of [
    rec(1, CITY, ROLE_TYPE, "r1", { who: ALICE, kind: "coordinator", ok: true }),
    rec(2, ALICE, INVITE_TYPE, "i1", { hash }),
    rec(4, CITY, CARD_TYPE, CARD_KEY, { name: "Polis", about: "City", listed: true }),
    rec(5, ALICE, ASK_TYPE, "a1", { about: "Updated" }),
    rec(7, ALICE, "ev/event", "e1", { title: "Demo", start: 2000, end: 3000, place: "Hall", about: "" }),
    rec(13, CITY, "pol/svc", "social", { on: true, by: ALICE }),
  ]) {
    state = unit.apply(state, r);
  }
  const encoded = encodePathsSnapshot(state.latest);
  expect(encoded).toBeInstanceOf(Uint8Array);
  const decoded = decodePathsSnapshot(encoded as Uint8Array);
  expect(decoded).toBeDefined();
  const rehydrated = unit.view({ ...state, latest: decoded as typeof state.latest });
  expect(rehydrated.card).toEqual(unit.view(state).card);
  expect([...rehydrated.switches]).toEqual([...unit.view(state).switches]);
});

test("embassyUnit preserves join self-introduction notes order-invariantly", () => {
  const unit = embassyUnit(CITY);
  const applicant = "did:zu:bob";
  const joinRec = rec(2, applicant, ROLE_TYPE, "join-bob", { who: applicant, kind: "resident", ok: true, note: "  来自清迈共居社区  " });
  const res = checkUnit(unit, [rec(1, CITY, ROLE_TYPE, "r1", { who: ALICE, kind: "coordinator", ok: true }), joinRec], []);
  expect(res.town.notes?.get(joinRec.cid.toString())).toBe("来自清迈共居社区");
});

test("embassyUnit folds coordinator-signed city social/grant records order-invariantly and ignores non-coordinators", () => {
  const unit = embassyUnit(CITY);
  const xKey = grantKey("x", CITY, "x-1");
  const bskyKey = grantKey("bsky", CITY, "did:plc:org");
  const joinAlice = rec(0, ALICE, ROLE_TYPE, "r0", { who: ALICE, kind: "resident", ok: true });
  const admitAlice = rec(1, CITY, ROLE_TYPE, "r1", { who: ALICE, kind: "resident", ok: true }, CITY, [joinAlice.cid]);
  const coordAlice = rec(2, CITY, ROLE_TYPE, "r2", { who: ALICE, kind: "coordinator", ok: true }, CITY, [admitAlice.cid]);
  const res = checkUnit(
    unit,
    [
      joinAlice,
      admitAlice,
      coordAlice,
      rec(3, ALICE, SOCIAL_GRANT_TYPE, xKey, {
        platform: "x",
        holder: CITY,
        account: "x-1",
        handle: "zuchiangmai",
        shared: true,
        members: [BOB],
        roles: ["curator"],
      }),
      rec(4, BOB, SOCIAL_GRANT_TYPE, xKey, {
        platform: "x",
        holder: CITY,
        account: "x-1",
        shared: true,
        members: [ALICE],
        roles: [],
      }),
      rec(5, ALICE, SOCIAL_GRANT_TYPE, bskyKey, {
        platform: "bsky",
        holder: CITY,
        account: "did:plc:org",
        shared: true,
        members: [BOB],
        roles: [],
      }),
      rec(6, ALICE, SOCIAL_GRANT_TYPE, bskyKey, {
        platform: "bsky",
        holder: CITY,
        account: "did:plc:org",
        shared: false,
        members: [],
        roles: [],
      }),
    ],
    [
      rec(7, BOB, SOCIAL_GRANT_TYPE, grantKey("x", BOB, "x-personal"), {
        platform: "x",
        holder: BOB,
        account: "x-personal",
        shared: true,
        members: [ALICE],
        roles: [],
      }),
    ],
  );
  expect(res.socialGrants).toEqual([
    expect.objectContaining({
      platform: "x",
      account: "x-1",
      handle: "zuchiangmai",
      by: ALICE,
      shared: true,
      members: [BOB],
      roles: ["curator"],
    }),
  ]);
});

test("embassyUnit folds associated visitor accounts and drops revoked visitor gardens", () => {
  const unit = embassyUnit(CITY);
  const GUEST = "did:zu:guest";
  const joinAlice = rec(0, ALICE, ROLE_TYPE, "r0", { who: ALICE, kind: "resident", ok: true });
  const admitAlice = rec(1, CITY, ROLE_TYPE, "r1", { who: ALICE, kind: "resident", ok: true }, CITY, [joinAlice.cid]);
  const coordAlice = rec(2, CITY, ROLE_TYPE, "r2", { who: ALICE, kind: "coordinator", ok: true }, CITY, [admitAlice.cid]);
  const guestName = rec(3, GUEST, "garden/name", "lye", {});
  const guestCard = rec(4, GUEST, "site/card", "card", { name: "Dr. Kim Lye" });
  const guestGrant = rec(5, ALICE, "pol/grant", `${GUEST}~ai`, { to: GUEST, service: "ai", add: 500000 });
  const before = checkUnit(unit, [joinAlice, admitAlice, coordAlice, guestName, guestCard, guestGrant], []);
  expect(before.visitors).toEqual([
    expect.objectContaining({ id: GUEST, handle: "lye", garden: true, services: ["ai", "garden", "storage"] }),
  ]);

  const revoke = rec(6, ALICE, GARDEN_REVOKE_TYPE, GUEST, { who: GUEST, reason: "duplicate" });
  const after = checkUnit(unit, [joinAlice, admitAlice, coordAlice, guestName, guestCard, guestGrant, revoke], []);
  expect(after.visitors).toEqual([expect.objectContaining({ id: GUEST, handle: "", garden: false, services: ["ai"] })]);
});
