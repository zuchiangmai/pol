import { Cid } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { parseRecordCursor, recordCursor } from "../src/records.ts";
import {
  deleteCausalRow,
  isCausalRowAlive,
  mergeCausalRow,
  mergeCausalTables,
  PodRangeTable,
  podRowCursor,
  writeCausalRow,
} from "../src/table.ts";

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
});
