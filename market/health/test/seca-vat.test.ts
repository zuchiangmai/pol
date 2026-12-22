import { describe, expect, it } from "vitest";
import { C, sideDigits, vatBands, vatLevel, waistOf } from "../src/client/devices/seca/seca-model.ts";
import { ingestResult } from "../src/client/lib/health/db/ingest.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 22, 8);
const scan = (values: Record<string, number | string | null>) => ({ start_ms: NOW, tz_min: 480, device: "seca-mbca-01", values });

describe("the VAT bands of one measurement", () => {
  it("need both boundaries, above zero and in order, or there are none", () => {
    expect(vatBands(scan({ [C.vatFrom]: 2.3, [C.vatHighFrom]: 3.6 }))).toEqual({ from: 2.3, high: 3.6 });
    expect(vatBands(scan({ [C.vatFrom]: 2.3 }))).toBeNull();
    expect(vatBands(scan({ [C.vatHighFrom]: 3.6 }))).toBeNull();
    expect(vatBands(scan({ [C.vatFrom]: 3.6, [C.vatHighFrom]: 2.3 }))).toBeNull();
    expect(vatBands(scan({ [C.vatFrom]: 0, [C.vatHighFrom]: 2.3 }))).toBeNull();
    expect(vatBands(scan({}))).toBeNull();
  });

  it("put a value in the band where start ≤ v < end, so a boundary belongs to the band above it", () => {
    const b = { from: 2.3, high: 3.6 };
    const s = scan({});
    expect([1.2, 2.29, 2.3, 3.59, 3.6, 9].map((v) => vatLevel(s, v, b))).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it("take the backend's level when it sends one, and give no level for a label it doesn't know", () => {
    const b = { from: 2.3, high: 3.6 };
    expect(vatLevel(scan({ [C.vatLevel]: "Increased" }), 1, b)).toBe(1);
    expect(vatLevel(scan({ [C.vatLevel]: "Borderline" }), 1, b)).toBe(-1);
  });
});

describe("the VAT value shown next to its bands", () => {
  it("keeps one decimal unless rounding would put it on the other side of a boundary", () => {
    expect(sideDigits(2.5, [2.3, 3.6])).toBe(1);
    expect(sideDigits(2.3, [2.3, 3.6])).toBe(1);
    expect(sideDigits(2.29, [2.3, 3.6])).toBe(2);
    expect(sideDigits(2.296, [2.3, 3.6])).toBe(3);
    expect(sideDigits(3.58, [2.3, 3.6])).toBe(2);
  });
});

describe("the waist typed before a test", () => {
  it("is a whole number of centimetres from 30 to 200, and empty means none this time", () => {
    expect(["", "  ", "82", " 82 ", "30", "200"].map(waistOf)).toEqual([null, null, 82, 82, 30, 200]);
    expect(["82.5", "82,5", "29", "201", "abc", "-80", "1e2", "0082"].map(waistOf)).toEqual([
      "bad",
      "bad",
      "bad",
      "bad",
      "bad",
      "bad",
      "bad",
      "bad",
    ]);
  });
});

describe("a seca result with VAT bands", () => {
  it("is saved straight away rather than held for review", () => {
    const db = freshDb();
    seedMetrics(db);
    const out = ingestResult(
      db,
      {
        v: 1,
        id: "seca-vat-0001",
        src: "lab:seca-mbca-01",
        at: NOW,
        tz: 480,
        obs: [
          { code: "x:waist_circumference", v: 89, u: "cm" },
          { code: "x:visceral_adipose_tissue", v: 2.5, u: "L" },
          { code: "x:seca/vat_increased_from", v: 2.3, u: "L" },
          { code: "x:seca/vat_high_from", v: 3.6, u: "L" },
          { code: "x:seca/vat_level", v: "Increased" },
        ],
      },
      { now: NOW },
    );
    expect(out.outcome).toBe("saved");
    const rows = db.all<{ code: string; value: unknown }>(
      "SELECT m.code, o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id ORDER BY m.code",
    );
    expect(rows).toEqual([
      { code: "x:seca/vat_high_from", value: 3.6 },
      { code: "x:seca/vat_increased_from", value: 2.3 },
      { code: "x:seca/vat_level", value: "Increased" },
      { code: "x:visceral_adipose_tissue", value: 2.5 },
      { code: "x:waist_circumference", value: 0.89 },
    ]);
  });
});
