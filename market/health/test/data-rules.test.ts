import { describe, expect, it } from "vitest";
import { ingestResult } from "../src/client/lib/health/db/ingest.ts";
import { MAX_SKEW_MS } from "../src/client/lib/health/db/merge.ts";
import { begin, newUid } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { tzMin } from "../src/client/lib/health/whoop/decode.ts";
import { freshDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 10, 28, 12);
const v7 = (ms: number, tail = "8000-000000000001") => {
  const h = ms.toString(16).padStart(12, "0");
  return `${h.slice(0, 8)}-${h.slice(8)}-7000-${tail}`;
};
const db = () => {
  const d = freshDb();
  seedMetrics(d);
  return d;
};
const lab = { connector: "lab", externalId: "dev-1", name: "dev-1" };

describe("WHOOP offsets", () => {
  it("are taken within ±14:00 and refused beyond it or with minutes past 59", () => {
    expect([tzMin("+08:00"), tzMin("-05:30"), tzMin("Z"), tzMin("+14:00"), tzMin("-14:00")]).toEqual([480, -330, 0, 840, -840]);
    expect([tzMin("+14:01"), tzMin("+99:59"), tzMin("+08:60"), tzMin("-15:00"), tzMin("8:00")]).toEqual([null, null, null, null, null]);
  });
});

describe("a new import's uid", () => {
  it("is the clock's UUIDv7 when nothing here is later", () => {
    const d = db();
    begin(d, lab, "result@1", null, { uid: v7(NOW - 1000) });
    expect(newUid(d, () => v7(NOW))).toBe(v7(NOW));
  });

  it("goes one above the largest UUIDv7 here when the clock is behind it", () => {
    const d = db();
    begin(d, lab, "result@1", null, { uid: v7(NOW + 5000, "8000-0000000000ff") });
    expect(newUid(d, () => v7(NOW))).toBe(v7(NOW + 5000, "8000-000000000100"));
  });

  it("takes its floor from the largest uid that parses as a UUIDv7, not from a larger string that doesn't", () => {
    const d = db();
    begin(d, lab, "result@1", null, { uid: "zzzzzzzz-zzzz-7zzz-zzzz-zzzzzzzzzzzz" });
    begin(d, { ...lab, externalId: "dev-2", name: "dev-2" }, "result@1", null, { uid: v7(NOW + 5000) });
    expect(newUid(d, () => v7(NOW))).toBe(v7(NOW + 5000, "8000-000000000002"));
  });
});

describe("a signed result's id", () => {
  const doc = (id: string) => ({ v: 1, id, src: "lab:dev-1", at: NOW, tz: 480, obs: [{ code: "loinc:29463-7", v: 70, u: "kg" }] });

  it("is refused when it is a UUIDv7 from more than a day ahead, as a merge would refuse it", () => {
    expect(() => ingestResult(db(), doc(v7(NOW + MAX_SKEW_MS + 1)), { now: NOW })).toThrow(/bad_result|future/);
  });

  it("is taken when it is a UUIDv7 within a day ahead, or not a UUIDv7 at all", () => {
    expect(ingestResult(db(), doc(v7(NOW + MAX_SKEW_MS)), { now: NOW }).outcome).toBe("saved");
    expect(ingestResult(db(), doc("result-0001"), { now: NOW }).outcome).toBe("saved");
  });

  const of = (obs: object[]) => ({ ...doc("result-0002"), obs });

  it("asks first when two sides of one reading share a code and a time, since only one could be kept", () => {
    const two = of([
      { code: "loinc:29463-7", v: 70, u: "kg", s: "left" },
      { code: "loinc:29463-7", v: 71, u: "kg", s: "right" },
    ]);
    expect(ingestResult(db(), two, { now: NOW }).outcome).toBe("review");
  });

  it("needs no unit when every unit it could be gives the same number", () => {
    expect(ingestResult(db(), of([{ code: "loinc:1742-6", v: 30 }]), { now: NOW }).outcome).toBe("saved");
    expect(ingestResult(db(), of([{ code: "loinc:29463-7", v: 70 }]), { now: NOW }).outcome).toBe("review");
  });
});
