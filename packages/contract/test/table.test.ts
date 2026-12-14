import { Cid, compareBytes, encode, type Value, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { parseRecordCursor, recordCursor } from "../src/records.ts";
import {
  type CausalRow,
  deleteCausalRow,
  isCausalRowAlive,
  mergeCausalRow,
  mergeCausalTables,
  PodRangeTable,
  podRowCursor,
  writeCausalRow,
} from "../src/table.ts";

function serializeCausalRow(row: CausalRow): ValueMap {
  const cols: ValueMap = {};
  for (const [k, v] of Object.entries(row.cols)) cols[k] = v;
  return { key: row.key, cl: row.cl, at: row.at, cols, body: row.body };
}

function serializeCausalTable(table: Readonly<Record<string, CausalRow>>): ValueMap {
  const out: ValueMap = {};
  for (const [k, row] of Object.entries(table)) out[k] = serializeCausalRow(row);
  return out;
}

function expectExactBytes(a: Value, b: Value): void {
  const ba = encode(a);
  const bb = encode(b);
  expect(ba).toEqual(bb);
  expect(compareBytes(ba, bb)).toBe(0);
}

describe("RecordQuery cursor helpers", () => {
  test("round-trips valid signed 64-bit timestamps and CIDs and rejects malformed cursors", () => {
    const cid = Cid.parse("bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const encoded = recordCursor(1794528000123, cid);
    const decoded = parseRecordCursor(encoded);
    expect(decoded?.at).toBe(1794528000123n);
    expect(decoded?.cid.equals(cid)).toBe(true);

    expect(parseRecordCursor("")).toBeUndefined();
    expect(parseRecordCursor("not-a-cursor")).toBeUndefined();
    expect(parseRecordCursor("abc.bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeUndefined();
    expect(parseRecordCursor("123.notacid")).toBeUndefined();
  });
});

describe("PodRangeTable contiguous primary and secondary range scans", () => {
  test("maintains current winners only, deletes tombstones, and scans numeric/string secondary ranges with cursors", () => {
    const table = new PodRangeTable({
      start: { field: "start", kind: "number" },
      tag: { field: "meta.tag", kind: "string" },
    });

    table.upsert({
      key: "e1",
      by: "did:zu:alice",
      to: "did:zu:city",
      at: 100,
      cid: "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab",
      pending: false,
      body: { title: "Morning Yoga", start: 1000, meta: { tag: "wellness/yoga" } },
    });
    table.upsert({
      key: "e2",
      by: "did:zu:bob",
      to: "did:zu:city",
      at: 200,
      cid: "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaac",
      pending: false,
      body: { title: "Noon Workshop", start: 2000, meta: { tag: "tech/sqlite" } },
    });
    table.upsert({
      key: "e3",
      by: "did:zu:carol",
      to: "did:zu:city",
      at: 300,
      cid: "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad",
      pending: true,
      body: { title: "Evening Salon", start: 3000, meta: { tag: "tech/crdt" } },
    });

    table.upsert({
      key: "e1",
      by: "did:zu:alice",
      to: "did:zu:city",
      at: 350,
      cid: "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae",
      pending: false,
      body: { title: "Late Afternoon Yoga", start: 2500, meta: { tag: "wellness/breath" } },
    });

    const midWindow = table.query({
      where: { index: "start", gte: 1500, lt: 3000 },
      order: "asc",
    });
    expect(midWindow.map((r) => [r.key, r.body.start])).toEqual([
      ["e2", 2000],
      ["e1", 2500],
    ]);

    const page1 = table.query({
      where: { index: "start", gte: 1000 },
      order: "asc",
      limit: 2,
    });
    expect(page1.map((r) => r.key)).toEqual(["e2", "e1"]);
    const secondRow = page1[1];
    if (!secondRow) throw new Error("expected second row");
    const cursor = podRowCursor(secondRow, { field: "start", kind: "number" });
    const page2 = table.query({
      where: { index: "start", gte: 1000 },
      order: "asc",
      limit: 2,
      after: cursor,
    });
    expect(page2.map((r) => r.key)).toEqual(["e3"]);

    const tech = table.query({
      where: { index: "tag", prefix: "tech/" },
      order: "asc",
    });
    expect(tech.map((r) => r.key)).toEqual(["e3", "e2"]);

    expect(table.delete("did:zu:bob", "e2")).toBe(true);
    expect(table.size).toBe(2);
    expect(table.query({ where: { index: "start", gte: 1000 }, order: "asc" }).map((r) => r.key)).toEqual(["e1", "e3"]);
  });
});

describe("CLSet column-level CRDT (CausalRow)", () => {
  test("merges concurrent offline column edits and handles delete/resurrect via odd/even causal length", () => {
    const base = writeCausalRow(undefined, "draft-1", { title: "Init", notes: "v1" }, 100);
    expect(base.cl).toBe(1);
    expect(isCausalRowAlive(base)).toBe(true);

    const devA = writeCausalRow(base, "draft-1", { title: "Updated Title", notes: "v1" }, 110);
    const devB = writeCausalRow(base, "draft-1", { title: "Init", notes: "Expanded notes" }, 120);

    const ab = mergeCausalRow(devA, devB);
    const ba = mergeCausalRow(devB, devA);
    expect(ab).toEqual(ba);
    expect(ab.body).toEqual({ title: "Updated Title", notes: "Expanded notes" });

    const deleted = deleteCausalRow(base, "draft-1", 115);
    expect(deleted.cl).toBe(2);
    expect(isCausalRowAlive(deleted)).toBe(false);
    expect(isCausalRowAlive(mergeCausalRow(devA, deleted))).toBe(false);

    const resurrected = writeCausalRow(deleted, "draft-1", { title: "Reborn" }, 130);
    expect(resurrected.cl).toBe(3);
    const mergedMap = mergeCausalTables({ "draft-1": deleted }, { "draft-1": resurrected });
    const reborn = mergedMap["draft-1"];
    if (!reborn) throw new Error("expected reborn row");
    expect(isCausalRowAlive(reborn)).toBe(true);
    expect(mergedMap["draft-1"]?.body).toEqual({ title: "Reborn" });
  });

  test("normalizes even-cl tombstones identically across every branch of mergeCausalRow and mergeCausalTables", () => {
    const tombstone: CausalRow = { key: "k", cl: 2, at: 50, cols: { c1: 1 }, body: { c1: "stale" } };
    const older: CausalRow = { key: "k", cl: 1, at: 10, cols: { c1: 1 }, body: { c1: "v1" } };
    const expected: CausalRow = { key: "k", cl: 2, at: 50, cols: {}, body: {} };

    const fromSelf = mergeCausalRow(tombstone, tombstone);
    const fromOlderLeft = mergeCausalRow(older, tombstone);
    const fromOlderRight = mergeCausalRow(tombstone, older);
    expectExactBytes(serializeCausalRow(fromSelf), serializeCausalRow(expected));
    expectExactBytes(serializeCausalRow(fromOlderLeft), serializeCausalRow(expected));
    expectExactBytes(serializeCausalRow(fromOlderRight), serializeCausalRow(expected));
    expectExactBytes(serializeCausalRow(mergeCausalRow(fromSelf, fromSelf)), serializeCausalRow(expected));
    expectExactBytes(serializeCausalRow(mergeCausalRow(fromSelf, tombstone)), serializeCausalRow(expected));

    const expectedMap = { k: expected };
    expectExactBytes(serializeCausalTable(mergeCausalTables({ k: tombstone }, {})), serializeCausalTable(expectedMap));
    expectExactBytes(serializeCausalTable(mergeCausalTables({}, { k: tombstone })), serializeCausalTable(expectedMap));
    expectExactBytes(serializeCausalTable(mergeCausalTables({ k: tombstone }, { k: tombstone })), serializeCausalTable(expectedMap));
    expectExactBytes(serializeCausalTable(mergeCausalTables({ k: older }, { k: tombstone })), serializeCausalTable(expectedMap));
  });

  test("satisfies exact DRISL byte commutativity, associativity, and idempotence on CausalRow including dirty tombstones", () => {
    const arbVal: fc.Arbitrary<Value> = fc.oneof(
      fc.constantFrom(null, true, false, 0, 1, "a", "b"),
      fc.constantFrom({ x: 1, y: 2 }, { y: 2, x: 1 }),
    );
    const arbRow = (key: string): fc.Arbitrary<CausalRow> =>
      fc.record({
        key: fc.constant(key),
        cl: fc.integer({ min: 0, max: 5 }),
        at: fc.integer({ min: 0, max: 20 }),
        cols: fc.dictionary(fc.constantFrom("c1", "c2", "c3"), fc.integer({ min: 0, max: 3 }), {
          maxKeys: 3,
          noNullPrototype: true,
        }),
        body: fc.dictionary(fc.constantFrom("c1", "c2", "c3"), arbVal, { maxKeys: 3, noNullPrototype: true }),
      });
    const arbTable: fc.Arbitrary<Record<string, CausalRow>> = fc
      .record({
        r1: fc.option(arbRow("r1"), { nil: undefined }),
        r2: fc.option(arbRow("r2"), { nil: undefined }),
      })
      .map((rec) => {
        const out: Record<string, CausalRow> = {};
        if (rec.r1) out.r1 = rec.r1;
        if (rec.r2) out.r2 = rec.r2;
        return out;
      });

    fc.assert(
      fc.property(arbRow("k"), arbRow("k"), arbRow("k"), (a, b, c) => {
        expectExactBytes(serializeCausalRow(mergeCausalRow(a, b)), serializeCausalRow(mergeCausalRow(b, a)));
        expectExactBytes(
          serializeCausalRow(mergeCausalRow(mergeCausalRow(a, b), c)),
          serializeCausalRow(mergeCausalRow(a, mergeCausalRow(b, c))),
        );
        const aa = mergeCausalRow(a, a);
        expectExactBytes(serializeCausalRow(mergeCausalRow(aa, aa)), serializeCausalRow(aa));
        expectExactBytes(serializeCausalRow(mergeCausalRow(aa, a)), serializeCausalRow(aa));
        if (!isCausalRowAlive(aa)) {
          expect(aa.cols).toEqual({});
          expect(aa.body).toEqual({});
        }
      }),
      { numRuns: 400 },
    );

    fc.assert(
      fc.property(arbTable, arbTable, arbTable, (a, b, c) => {
        expectExactBytes(serializeCausalTable(mergeCausalTables(a, b)), serializeCausalTable(mergeCausalTables(b, a)));
        expectExactBytes(
          serializeCausalTable(mergeCausalTables(mergeCausalTables(a, b), c)),
          serializeCausalTable(mergeCausalTables(a, mergeCausalTables(b, c))),
        );
        const aa = mergeCausalTables(a, a);
        expectExactBytes(serializeCausalTable(mergeCausalTables(a, {})), serializeCausalTable(aa));
        expectExactBytes(serializeCausalTable(mergeCausalTables({}, a)), serializeCausalTable(aa));
        expectExactBytes(serializeCausalTable(mergeCausalTables(aa, aa)), serializeCausalTable(aa));
      }),
      { numRuns: 300 },
    );
  });
});
