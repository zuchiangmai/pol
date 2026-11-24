import { checkUnit } from "@pol/app-kit";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Cid, type Header, ROLE_TYPE, recordCid, type ValueMap } from "@pol/zu";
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
