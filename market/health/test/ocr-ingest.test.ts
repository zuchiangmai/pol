import { describe, expect, it } from "vitest";
import { ingestOcr, type OcrInput, type OcrSource } from "../src/client/lib/health/db/ocr.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const input = (sha: string, source?: OcrSource): OcrInput => ({
  sha,
  ...(source ? { source } : {}),
  items: [{ name: "葡萄糖", v: 5.6, unit: "mmol/L", text: "葡萄糖 5.6 mmol/L" }],
  text: "葡萄糖 5.6 mmol/L",
  at: Date.UTC(2026, 10, 20, 4),
  tz: 480,
});

describe("ingestOcr", () => {
  it("records whether the lines came from a PDF text layer, recognized images or both", () => {
    const db = freshDb();
    seedMetrics(db);
    const parsers = (["text", "mixed", "ocr", undefined] as const).map((s, i) => {
      const { importId } = ingestOcr(db, input(String(i).repeat(64), s));
      return db.all<{ parser: string }>("SELECT parser FROM import WHERE id = ?", [importId])[0]?.parser;
    });
    expect(parsers).toEqual(["pdf-text@1", "pdf-text+ocr-ppv5@1", "ocr-ppv5@2", "ocr-ppv5@2"]);
  });

  it("takes the AI's pick only when the metric exists, the kind of result matches and the unit fits; a name lookup comes first", () => {
    const db = freshDb();
    seedMetrics(db);
    const row = (name: string, v: number | string, unit: string, pre: string) => ({ name, v, unit, text: `${name} ${v} ${unit}`, pre });
    const { importId } = ingestOcr(db, {
      sha: "f".repeat(64),
      source: "ai",
      items: [
        row("GLU-X", 98, "mg/dL", "loinc:2339-0"),
        row("GLU-X", 98, "mmHg", "loinc:2339-0"),
        row("表面抗体定性", "Negative", "", "loinc:16935-9"),
        row("某项", 1, "", "loinc:0000-0"),
        row("Anti-HBs level", 6.8, "mIU/mL", "loinc:2339-0"),
      ],
      text: "",
      at: Date.UTC(2026, 3, 10, 4),
      tz: 420,
    });
    const meta = db.all<{ meta: string }>("SELECT meta FROM import WHERE id = ?", [importId])[0]?.meta ?? "{}";
    const codes = (JSON.parse(meta) as { candidates: { items: { code?: string }[] } }).candidates.items.map((i) => i.code);
    expect(codes).toEqual(["loinc:2339-0", undefined, undefined, undefined, "loinc:16935-9"]);
  });

  it("refuses a source it does not know", () => {
    const db = freshDb();
    seedMetrics(db);
    expect(() => ingestOcr(db, input("a".repeat(64), "toString" as OcrSource))).toThrow(/bad_source/);
  });
});
