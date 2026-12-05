import { checkUnit, type HeldRecord, SEAT_ASSIGN_TYPE, seatInviteKey, seatLock } from "@pol/app-kit";
import { bodyCid, type Header, INVITE_TYPE, ROLE_TYPE, recordCid, sha256, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { whoUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const CY = "did:zu:cy";

function held(opts: { by?: string; to?: string; type: string; key: string; at: number; body?: ValueMap }): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: opts.by ?? ADA,
    ...(opts.to !== undefined ? { to: opts.to } : {}),
    type: opts.type,
    key: opts.key,
    at: opts.at,
    prev: [],
    body: opts.body === undefined ? null : bodyCid(opts.body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body: opts.body };
}

test("whoUnit folds the city's invitations, chain, handles and visa steps order-invariantly and notes when each person was admitted", () => {
  const secret = new Uint8Array(32).fill(3);
  const invite = held({
    to: CITY,
    type: INVITE_TYPE,
    key: seatInviteKey("lin"),
    at: 100,
    body: { hash: sha256(secret), seat: seatLock(secret), until: 9e12 },
  });
  const records = [
    held({ by: BOB, to: CITY, type: ROLE_TYPE, key: "j1", at: 50, body: { who: BOB, kind: "resident", ok: true } }),
    held({ by: CITY, to: CITY, type: ROLE_TYPE, key: "a1", at: 60, body: { who: BOB, kind: "resident", ok: true } }),
    held({ by: CITY, to: CITY, type: ROLE_TYPE, key: "a2", at: 90, body: { who: BOB, kind: "resident", ok: true } }),
    invite,
    held({ by: BOB, to: CITY, type: "garden/name", key: "bob", at: 110, body: {} }),
    held({ by: CY, to: CITY, type: ROLE_TYPE, key: "j2", at: 115, body: { who: CY, kind: "resident", ok: true } }),
    held({ to: CITY, type: SEAT_ASSIGN_TYPE, key: invite.cid.toString(), at: 120, body: { did: BOB } }),
  ];
  const unrelated = [
    held({ to: "did:zu:other", type: INVITE_TYPE, key: "x", at: 100, body: { hash: sha256(secret) } }),
    held({ to: CITY, type: "site/card", key: "card", at: 100, body: { name: "Ada", bio: "", links: [] } }),
    held({ by: ADA, to: CITY, type: "v02/link", key: "l", at: 100, body: {} }),
  ];
  const view = checkUnit(whoUnit(CITY), records, unrelated);
  expect(view.held.map((r) => Number(r.header.at))).toEqual([50, 60, 90, 100, 110, 115, 120]);
  expect(view.admitted).toEqual(
    new Map([
      [BOB, 60],
      [CY, 115],
    ]),
  );
});
