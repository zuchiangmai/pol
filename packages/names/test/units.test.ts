import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { namesUnit } from "../src/index.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function held(opts: { by?: string; to?: string; type: string; key: string; at: number; body?: ValueMap }): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: opts.by ?? ADA,
    to: opts.to ?? CITY,
    type: opts.type,
    key: opts.key,
    at: opts.at,
    prev: [],
    body: opts.body === undefined ? null : bodyCid(opts.body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body: opts.body };
}

test("namesUnit folds latest cards order-invariantly and ignores unrelated types", () => {
  const unit = namesUnit(CITY);
  const records: HeldRecord[] = [
    held({ type: "site/card", key: "card", at: 100, body: { name: "旧名", bio: "", links: [] } }),
    held({ type: "site/card", key: "card", at: 200, body: { name: "阿达", bio: "", links: [] } }),
  ];
  const unrelated: HeldRecord[] = [held({ type: "ev/event", key: "e1", at: 300, body: { title: "活动" } })];

  const book = checkUnit(unit, records, unrelated);
  expect(book.own.get(ADA)).toBe("阿达");
});
