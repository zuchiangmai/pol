import { checkUnit } from "@pol/app-kit";
import { foldDraft } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, Cid, type Header, RAW, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { foldHallRecords, hallRecordsUnit, signedBy } from "../src/unit.ts";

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

test("folded record by record, with paths retracted as records settle and are replaced, the counts match a fold from the start", () => {
  const unit = hallRecordsUnit();
  let x = 7;
  const rand = (n: number): number => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return Math.floor((x / 2 ** 32) * n);
  };
  const people = ["did:zu:ada", "did:zu:bob", "did:zu:cy"];
  const held = new Map<string, HeldRecord[]>();
  let state = unit.init();
  for (let i = 0; i < 300; i++) {
    const by = people[rand(3)] as string;
    const path = { by, type: rand(2) ? "notice/post" : "ev/join", key: `k${rand(20)}` };
    const id = `${path.by} ${path.type} ${path.key}`;
    const record = mk(path.by, `did:zu:city${rand(3)}`, path.type, path.key, 1000 + i, { n: i }, rand(2) === 0);
    // What the store answers at the path now: its records, the newest one perhaps settled.
    const now = [...(held.get(id) ?? []), record].map((r, j, all) =>
      j === all.length - 1 || rand(3) ? r : { cid: r.cid, header: r.header, body: r.body },
    );
    held.set(id, now);
    // The registry retracts the path and folds what it answers there now, under one batch's draft.
    const draft = foldDraft();
    state = unit.retract?.(state, path, draft) ?? state;
    for (const r of now) state = unit.apply(state, r, draft);

    const fresh = foldHallRecords([...held.values()].flat());
    const view = unit.view(state);
    expect([view.total, view.pending, [...view.byCity].sort(), [...view.byAuthorCount].sort()]).toEqual([
      fresh.total,
      fresh.pending,
      [...fresh.byCity].sort(),
      [...fresh.byAuthorCount].sort(),
    ]);
    expect(signedBy(view, by, 4)).toEqual(signedBy(fresh, by, 4));
  }
});
