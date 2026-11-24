import { checkUnit } from "@pol/app-kit";
import { LISTING_TYPE, WITHDRAWAL_TYPE } from "@pol/contract/market";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { pushAppsUnit, pushWatchUnit } from "../src/unit.ts";

const CITY = "did:zu:city1";

function mk(by: string, to: string, type: string, key: string, at: number, body?: ValueMap, pending = false): HeldRecord {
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
  return { cid: recordCid(header), header, body, ...(pending ? { pending: true as const } : {}) };
}

test("pushAppsUnit folds current app/* records and full listing history order-invariantly", () => {
  const v1 = mk("did:zu:ada", CITY, LISTING_TYPE, "demo", 1000, { version: "0.1.0" });
  const v2 = mk("did:zu:ada", CITY, LISTING_TYPE, "demo", 2000, { version: "0.2.0" }, true);
  const w1 = mk("did:zu:ada", CITY, WITHDRAWAL_TYPE, "old", 1500, { app: "did:zu:ada/old" });
  const ignored = [
    mk("did:zu:ada", "did:zu:other", LISTING_TYPE, "demo", 3000, { version: "0.3.0" }),
    mk("did:zu:ada", CITY, "notice/post", "n1", 3000, { text: "ignore" }),
  ];
  const view = checkUnit(pushAppsUnit(CITY), [v1, v2, w1], ignored);
  expect(view.current.map((r) => [r.header.type, r.header.key, r.header.at])).toEqual([
    [WITHDRAWAL_TYPE, "old", 1500],
    [LISTING_TYPE, "demo", 2000],
  ]);
  expect(view.history.map((r) => r.header.at)).toEqual([1000, 2000]);

  const count = checkUnit(pushWatchUnit(CITY), [v1, v2, w1], [mk("did:zu:ada", "did:zu:other", LISTING_TYPE, "x", 1000, {})]);
  expect(count).toBe(3);
});
