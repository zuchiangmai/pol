// A fold under a batch's draft (FoldDraft) copies each table once per batch and changes it in place after that.
// On random records in random orders, split into random batches, it shows what folding record by record without a
// draft shows, and never changes a state an earlier batch handed out.

import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import {
  allUnit,
  draftMap,
  EMPTY_PATHS,
  type FoldDraft,
  foldDraft,
  keyedUnit,
  latest,
  type RecordPath,
  retractPath,
  retractRecordsAtPath,
  sliceUnit,
  type Unit,
} from "../src/projection.ts";
import type { HeldRecord } from "../src/records.ts";

const CITY = "did:zu:city";
const PEOPLE = ["did:zu:alice", "did:zu:bob", "did:zu:carol"];

function random(seed: number): (n: number) => number {
  let x = seed >>> 0;
  return (n) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return Math.floor((x / 2 ** 32) * n);
  };
}

/** Random records at a few paths: replaced versions, removals (no body), the same `at` twice, records still pending. */
function records(seed: number, count: number): HeldRecord[] {
  const rand = random(seed);
  const out: HeldRecord[] = [];
  for (let i = 0; i < count; i++) {
    const body: ValueMap | undefined = rand(6) === 0 ? undefined : { text: `t${i}`, n: rand(5) };
    const header: Header = {
      $type: "record",
      v: 1,
      by: PEOPLE[rand(PEOPLE.length)] as string,
      to: CITY,
      type: rand(4) === 0 ? "note/other" : "note/post",
      key: `k${rand(6)}`,
      at: 1_000 + rand(8),
      prev: [],
      body: body === undefined ? null : bodyCid(body),
      pub: `p${seed}:${i}`,
      sig: new Uint8Array(64),
    };
    out.push({ cid: recordCid(header), header, body, ...(rand(4) === 0 ? { pending: true as const } : {}) });
  }
  return out;
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const rand = random(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const json = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => {
    if (v instanceof Map) return { map: [...v.entries()].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)) };
    if (typeof v === "bigint") return `${v}n`;
    if (v instanceof Uint8Array) return [...v].join(",");
    if (v !== null && typeof v === "object" && "bytes" in v && typeof v.toString === "function") return String(v);
    return v;
  });

const units: readonly Unit<unknown, unknown>[] = [
  sliceUnit("draft.slice", [{ to: CITY, type: "note/*" }]) as Unit<unknown, unknown>,
  allUnit("draft.all", [{ to: CITY, type: "note/post", all: true }]) as Unit<unknown, unknown>,
  keyedUnit({
    key: "draft.keyed",
    reads: [{ to: CITY, type: "note/post" }],
    decode: (r) => (typeof r.body?.text === "string" ? r.body.text : undefined),
    view: (paths) => paths,
  }) as Unit<unknown, unknown>,
];

test("folding in random batches under drafts shows what folding record by record shows, and keeps each batch's state", () => {
  for (const unit of units) {
    for (let seed = 1; seed <= 40; seed++) {
      const all = records(seed, 60);
      let alone = unit.init();
      for (const r of all) alone = unit.apply(alone, r);
      const want = json(unit.view(alone));

      const order = shuffled(all, seed * 31);
      const rand = random(seed * 97);
      const handedOut: { state: unknown; view: string }[] = [];
      let state = unit.init();
      for (let at = 0; at < order.length; ) {
        const size = 1 + rand(12);
        const draft = foldDraft();
        for (const r of order.slice(at, at + size)) state = unit.apply(state, r, draft);
        at += size;
        handedOut.push({ state, view: json(unit.view(state)) });
      }
      expect(json(unit.view(state))).toBe(want);
      for (const batch of handedOut) expect(json(unit.view(batch.state))).toBe(batch.view);
    }
  }
});

test("retracting a path under a draft and folding it again matches doing so without one, and leaves the old state", () => {
  for (const unit of units) {
    const retract = unit.retract;
    if (!retract) continue;
    for (let seed = 1; seed <= 20; seed++) {
      const all = records(seed, 40);
      let base = unit.init();
      for (const r of all) base = unit.apply(base, r);
      const baseView = json(unit.view(base));
      const paths = new Map<string, RecordPath>();
      for (const r of all) paths.set(`${r.header.by} ${r.header.type} ${r.header.key}`, r.header);
      for (const path of paths.values()) {
        const at = all.filter((r) => r.header.by === path.by && r.header.type === path.type && r.header.key === path.key);
        let plain = retract.call(unit, base, path);
        for (const r of at) plain = unit.apply(plain, r);
        const draft = foldDraft();
        let drafted = retract.call(unit, base, path, draft);
        for (const r of at) drafted = unit.apply(drafted, r, draft);
        expect(json(unit.view(drafted))).toBe(json(unit.view(plain)));
      }
      expect(json(unit.view(base))).toBe(baseView);
    }
  }
});

test("a draft copies a table it did not make once, then changes its own copy in place", () => {
  const draft: FoldDraft = foldDraft();
  const [first, second] = records(3, 2) as [HeldRecord, HeldRecord];
  const copied = latest(EMPTY_PATHS, first, (r) => r, draft);
  expect(copied).not.toBe(EMPTY_PATHS);
  expect(EMPTY_PATHS.size).toBe(0);
  expect(draft.owns(copied)).toBe(true);
  const changed = latest(copied, { ...second, header: { ...second.header, key: "fresh" } }, (r) => r, draft);
  expect(changed).toBe(copied);
  expect(changed.size).toBe(2);

  // The next batch's draft does not own the table: it copies it, and the first batch's table stays as it was.
  const next = foldDraft();
  const gone = retractPath(changed, first.header, next);
  expect(gone).not.toBe(changed);
  expect(changed.size).toBe(2);
  expect(gone.size).toBe(1);

  const byCid = new Map([[first.cid.toString(), first]]);
  const kept = retractRecordsAtPath(byCid, first.header, next);
  expect(kept).not.toBe(byCid);
  expect(byCid.size).toBe(1);
  expect(retractRecordsAtPath(byCid, { by: "did:zu:nobody", type: "x/y", key: "z" }, next)).toBe(byCid);

  // Without a draft every change is a copy.
  const own = draftMap(byCid, undefined);
  expect(own).not.toBe(byCid);
  expect(draftMap(own, undefined)).not.toBe(own);
});
