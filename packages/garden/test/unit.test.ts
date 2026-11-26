import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { gardenSpacesUnit } from "../src/unit.ts";

function mk(by: string, type: string, key: string, at: number, body?: ValueMap, pending = false): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    to: "did:zu:city",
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

test("gardenSpacesUnit is order-invariant and ignores unrelated records", () => {
  const unit = gardenSpacesUnit();
  const out = checkUnit(
    unit,
    [
      mk("did:zu:ada", "garden/name", "name", 100, { name: "ada" }),
      mk("did:zu:ada", "garden/name", "name", 200, { name: "ada2" }, true),
      mk("did:zu:bob", "garden/name", "name", 150, { name: "bob" }),
    ],
    [mk("did:zu:ada", "site/card", "card", 300, { name: "Ada" })],
  );
  expect(out.has("did:zu:ada")).toBe(true);
  expect(out.has("did:zu:bob")).toBe(true);
});
