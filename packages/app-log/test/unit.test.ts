import { checkUnit } from "@pol/app-kit";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { logRecordsUnit } from "../src/unit.ts";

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

test("logRecordsUnit folds records order-invariantly in chronological order", () => {
  const unit = logRecordsUnit(0);
  const view = checkUnit(unit, [
    mk("did:zu:bob", "did:zu:city1", "notice/post", "b", 2000, { text: "second" }, true),
    mk("did:zu:ada", "did:zu:city1", "notice/post", "a", 1000, { text: "first" }),
    mk("did:zu:ada", "did:zu:city1", "notice/post", "c", 3000, undefined),
  ]);
  expect(view.map((e) => [e.record.key, e.record.pending, e.record.removal])).toEqual([
    ["a", false, false],
    ["b", true, false],
    ["c", false, true],
  ]);
});
