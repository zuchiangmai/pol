import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, ROLE_TYPE, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { upgradeRolesUnit } from "../src/unit.ts";

function mk(to: string, type: string, key: string, at: number, body?: ValueMap): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: "did:zu:coord",
    to,
    type,
    key,
    at,
    prev: [],
    body: body === undefined ? null : bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

test("upgradeRolesUnit is order-invariant and ignores non-role records", () => {
  const unit = upgradeRolesUnit();
  const out = checkUnit(
    unit,
    [
      mk("did:zu:city-a", ROLE_TYPE, "r1", 100, { who: "did:zu:ada", kind: "resident", ok: true }),
      mk("did:zu:city-a", ROLE_TYPE, "r2", 200, { who: "did:zu:bob", kind: "coordinator", ok: true }),
      mk("did:zu:city-b", ROLE_TYPE, "r3", 150, { who: "did:zu:ada", kind: "resident", ok: true }),
    ],
    [mk("did:zu:city-a", "notice/post", "n1", 300, { text: "unrelated" })],
  );
  expect([...out.keys()].sort()).toEqual(["did:zu:city-a", "did:zu:city-b"]);
});
