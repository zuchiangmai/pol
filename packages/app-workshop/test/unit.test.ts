import { checkUnit } from "@pol/app-kit";
import { DEFAULT_TYPE, LISTING_TYPE, TAKEDOWN_TYPE } from "@pol/contract/market";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { workshopListingsUnit, workshopWatchUnit } from "../src/unit.ts";

const CITY = "did:zu:city1";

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

test("workshopListingsUnit and workshopWatchUnit fold city market records order-invariantly", () => {
  const l1 = mk("did:zu:ada", CITY, LISTING_TYPE, "demo", 1000, { version: "0.1.0" });
  const l2 = mk("did:zu:ada", CITY, LISTING_TYPE, "demo", 2000, { version: "0.2.0" });
  const d1 = mk("did:zu:coord", CITY, DEFAULT_TYPE, "did:zu:ada/demo", 2500, { app: "did:zu:ada/demo", ok: true });
  const t1 = mk("did:zu:coord", CITY, TAKEDOWN_TYPE, "did:zu:bob/bad", 3000, { app: "did:zu:bob/bad", ok: true });

  const listings = checkUnit(
    workshopListingsUnit(CITY),
    [l1, l2, d1, t1],
    [mk("did:zu:ada", CITY, "site/card", "card", 1500, { name: "Ada" }), mk("did:zu:ada", "did:zu:other", LISTING_TYPE, "x", 1000, {})],
  );
  expect(listings.map((r) => [r.header.type, r.header.at])).toEqual([
    [LISTING_TYPE, 2000],
    [DEFAULT_TYPE, 2500],
    [TAKEDOWN_TYPE, 3000],
  ]);

  const card = mk("did:zu:ada", CITY, "site/card", "card", 1500, { name: "Ada" });
  const watched = checkUnit(
    workshopWatchUnit(CITY, 0),
    [l1, l2, d1, card],
    [mk("did:zu:ada", CITY, "notice/post", "n1", 1000, { text: "ignore" })],
  );
  expect(watched).toBe(4);
});
