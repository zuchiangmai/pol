import { checkUnit, type HeldRecord } from "@pol/app-kit";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { tapeUnit } from "../src/units.ts";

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

test("tapeUnit folds takes and materials order-invariantly and ignores unrelated types", () => {
  const unit = tapeUnit(CITY);
  const records: HeldRecord[] = [
    held({ type: "tape/take", key: "t1", at: 100, body: { event: `${ADA}~e1`, title: "录制", start: 100, parts: [] } }),
    held({ type: "tape/take", key: "t1", at: 200, body: { event: `${ADA}~e1`, title: "录制", start: 100, end: 500, parts: [] } }),
  ];
  const unrelated: HeldRecord[] = [held({ type: "site/card", key: "card", at: 300, body: { name: "阿达" } })];

  const slice = checkUnit(unit, records, unrelated);
  expect(slice.takesOf(ADA)).toHaveLength(1);
  expect(slice.takesOf(ADA)[0]?.body.end).toBe(500);
});
