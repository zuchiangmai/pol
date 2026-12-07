import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { NOTE_TYPE, notesUnit } from "../src/index.ts";

function held(opts: { by?: string; type?: string; key: string; at: number; body?: ValueMap | undefined; pending?: true }): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: opts.by ?? "did:zu:ada",
    to: "did:zu:city",
    type: opts.type ?? NOTE_TYPE,
    key: opts.key,
    at: opts.at,
    prev: [],
    body: opts.body === undefined ? null : bodyCid(opts.body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body: opts.body, ...(opts.pending ? { pending: true as const } : {}) };
}

test("notesUnit folds notes newest-first, honors tombstones, and ignores unrelated types", () => {
  const unit = notesUnit(NOTE_TYPE);
  const records: HeldRecord[] = [
    held({ key: "n1", at: 100, body: { text: "old" } }),
    held({ key: "n1", at: 200, body: { text: "new" } }),
    held({ key: "n2", at: 150, body: { text: "deleted" } }),
    held({ key: "n2", at: 180, body: undefined }),
    held({ key: "n3", at: 300, body: { text: "pending" }, pending: true }),
  ];
  const unrelated: HeldRecord[] = [held({ type: "site/card", key: "card", at: 400, body: { name: "Ada" } })];

  const rows = checkUnit(unit, records, unrelated);
  expect(rows.map((r) => ({ key: r.key, text: r.text, pending: r.pending }))).toEqual([
    { key: "n3", text: "pending", pending: true },
    { key: "n1", text: "new", pending: false },
  ]);
});
