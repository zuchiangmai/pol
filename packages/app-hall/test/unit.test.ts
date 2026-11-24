import { checkUnit } from "@pol/app-kit";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, Cid, type Header, RAW, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { hallRecordsUnit, signedBy } from "../src/unit.ts";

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

test("hallRecordsUnit folds device records order-invariantly and counts by city, author, and pending", () => {
  const unit = hallRecordsUnit();
  const picCid = Cid.of(RAW, new Uint8Array([1, 2, 3, 4]));
  const records = [
    mk("did:zu:ada", "did:zu:city1", "notice/post", "a", 1000, { text: "hi" }),
    mk("did:zu:ada", "did:zu:city1", "arc/item", "b", 3000, { file: { $type: "blob", ref: picCid, mime: "image/png", size: 4 } }, true),
    mk("did:zu:bob", "did:zu:city2", "notice/post", "c", 2000, { text: "yo" }),
  ];
  const view = checkUnit(unit, records);
  expect(view.total).toBe(3);
  expect(view.pending).toBe(1);
  expect(view.byCity.get("did:zu:city1")).toBe(2);
  expect(view.byCity.get("did:zu:city2")).toBe(1);
  expect(view.byAuthorCount.get("did:zu:ada")).toBe(2);
  expect(view.blobCids.has(picCid.toString())).toBe(true);
  expect(signedBy(view, "did:zu:ada", 5)).toEqual([
    { type: "arc/item", at: 3000 },
    { type: "notice/post", at: 1000 },
  ]);
});
