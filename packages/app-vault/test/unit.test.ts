import { checkUnit } from "@pol/app-kit";
import type { HeldRecord } from "@pol/contract/records";
import { blobRef, bodyCid, type Header, recordCid, utf8, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { vaultRecordsUnit } from "../src/unit.ts";

function mk(by: string, to: string | undefined, type: string, key: string, at: number, body?: ValueMap, pending = false): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    ...(to === undefined ? {} : { to }),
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

test("vaultRecordsUnit folds records order-invariantly and extracts blob refs and v02 claims", () => {
  const unit = vaultRecordsUnit(0);
  const pic = blobRef(utf8("png-bytes"), "image/png");
  const view = checkUnit(unit, [
    mk("did:zu:alice", "did:zu:cityA", "ev/event", "e1", 2000, { title: "Demo", cover: pic }, true),
    mk("did:zu:alice", "did:zu:cityA", "v02/from", "old-alice-id", 1000, { ok: true }),
    mk("did:zu:cityA", "did:zu:cityA", "arc/item", "old-1", 1500, { title: "Migrated", v02: { by: "old-alice-id" } }),
  ]);
  expect(view.items.map((i) => i.header.key)).toEqual(["old-alice-id", "old-1", "e1"]);
  expect(view.v02Claims.get("did:zu:alice")?.has("old-alice-id")).toBe(true);
  expect(view.items[2]?.blobs).toEqual([{ cid: pic.ref.toString(), mime: "image/png", size: 9 }]);
});
