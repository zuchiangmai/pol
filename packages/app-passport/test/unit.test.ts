import { checkUnit } from "@pol/app-kit";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, INVITE_TYPE, ROLE_TYPE, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { passportBookletUnit } from "../src/unit.ts";

function mk(by: string, to: string, type: string, key: string, at: number, body?: ValueMap): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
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

test("passportBookletUnit folds only the five passport record families order-invariantly", () => {
  const view = checkUnit(
    passportBookletUnit(),
    [
      mk("did:zu:ada", "did:zu:city1", ROLE_TYPE, "r1", 1000, { who: "did:zu:ada", kind: "resident", ok: true }),
      mk("did:zu:coord", "did:zu:city1", INVITE_TYPE, "i1", 1500, { hash: new Uint8Array(32) }),
      mk("did:zu:city1", "did:zu:city1", CITY_CARD_TYPE, CITY_CARD_KEY, 2000, { name: "4Seas", about: "home" }),
      mk("did:zu:ada", "did:zu:city1", "site/card", "card", 2500, { name: "Ada" }),
      mk("did:zu:ada", "did:zu:city1", "garden/name", "ada", 3000, { name: "ada" }),
    ],
    [
      mk("did:zu:ada", "did:zu:city1", "notice/post", "n1", 4000, { text: "unrelated" }),
      mk("did:zu:ada", "did:zu:city1", "site/card", "other", 4100, { name: "not card key" }),
    ],
  );
  expect(view.revision).toBe(5);
});
