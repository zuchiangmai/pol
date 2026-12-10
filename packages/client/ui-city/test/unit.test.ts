import { checkUnit } from "@pol/app-kit";
import type { HeldRecord } from "@pol/contract/records";
import {
  bodyCid,
  type Cid,
  claimCode,
  type Header,
  INVITE_TYPE,
  ROLE_TYPE,
  recordCid,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  sha256,
  type ValueMap,
} from "@pol/zu";
import { expect, test } from "vitest";
import { cityRolesUnit } from "../src/unit.ts";

const CITY = "did:zu:city1";

function mk(by: string, to: string, type: string, key: string, at: number, body?: ValueMap, prev: Cid[] = []): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    to,
    type,
    key,
    at,
    prev,
    body: body === undefined ? null : bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

test("cityRolesUnit folds city/role records order-invariantly and ignores other records", () => {
  const unit = cityRolesUnit(CITY, 0);
  const r0 = mk("did:zu:ada", CITY, ROLE_TYPE, "r0", 500, { who: "did:zu:ada", kind: "resident", ok: true });
  const r0b = mk(CITY, CITY, ROLE_TYPE, "r0b", 800, { who: "did:zu:ada", kind: "resident", ok: true }, [r0.cid]);
  const r1 = mk(CITY, CITY, ROLE_TYPE, "r1", 1000, { who: "did:zu:ada", kind: "coordinator", ok: true }, [r0b.cid]);
  const r2 = mk("did:zu:bob", CITY, ROLE_TYPE, "r2", 2000, { who: "did:zu:bob", kind: "resident", ok: true }, [r1.cid]);
  const r3 = mk("did:zu:ada", CITY, ROLE_TYPE, "r3", 3000, { who: "did:zu:bob", kind: "resident", ok: true }, [r2.cid]);
  const r4 = mk("did:zu:ada", CITY, ROLE_TYPE, "r4", 4000, { who: "did:zu:bob", kind: "curator", ok: true }, [r3.cid]);
  const view = checkUnit(
    unit,
    [r0, r0b, r1, r2, r3, r4],
    [
      mk("did:zu:ada", CITY, "notice/post", "n1", 1500, { text: "ignore" }),
      mk("did:zu:ada", "did:zu:other", ROLE_TYPE, "r5", 1600, { who: "did:zu:bob", kind: "coordinator", ok: true }),
    ],
  );
  expect(view.state.residents.has("did:zu:ada")).toBe(true);
  expect(view.state.residents.has("did:zu:bob")).toBe(true);
  expect([...(view.state.roles.get("did:zu:ada") ?? [])]).toContain("coordinator");
  expect([...(view.state.roles.get("did:zu:bob") ?? [])]).toContain("curator");
});

test("cityRolesUnit folds reserved seat invitations and seat/claim settlements order-invariantly", () => {
  const unit = cityRolesUnit(CITY, 0);
  const secret = new Uint8Array(16).fill(8);
  const inv = mk(CITY, CITY, INVITE_TYPE, seatInviteKey("bob"), 100, {
    hash: sha256(secret),
    seat: seatLock(secret),
    until: 9_000,
  });
  const standIn = seatDid(inv.cid.toString());
  const grant = mk(CITY, CITY, ROLE_TYPE, "r0", 150, { who: standIn, kind: "curator", ok: true });
  const claim = mk("did:zu:bob", CITY, SEAT_CLAIM_TYPE, inv.cid.toString(), 200, { code: claimCode(secret) });
  const view = checkUnit(unit, [inv, grant, claim], []);
  expect(view.state.residents.has("did:zu:bob")).toBe(true);
  expect(view.state.seatDids.get(standIn)).toBe("did:zu:bob");
  expect([...(view.state.roles.get("did:zu:bob") ?? [])]).toContain("curator");
});
