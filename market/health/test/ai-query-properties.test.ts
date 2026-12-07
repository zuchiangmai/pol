import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { searchReports } from "../src/client/lib/health/db/ai-query.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const T = Date.UTC(2026, 11, 3, 4);
const GLUCOSE = "loinc:2345-7";

const arbWord = fc.constantFrom(
  "Glucose",
  "HbA1c",
  "mmol/L",
  "Creatinine",
  "Result",
  "High",
  "6.4",
  "eGFR",
  "葡萄糖",
  "偏高",
  "医生",
  "100%",
  "U_L",
);
const arbLine = fc.array(arbWord, { minLength: 1, maxLength: 4 }).map((w) => w.join(" "));
const arbCase = fc.constantFrom(
  (s: string) => s,
  (s: string) => s.toLowerCase(),
  (s: string) => s.toUpperCase(),
);

const arbReport = fc
  .array(arbLine, { minLength: 1, maxLength: 8 })
  .chain((lines) => fc.tuple(fc.constant(lines), fc.nat({ max: lines.length - 1 })))
  .chain(([lines, at]) => {
    const line = lines[at] as string;
    return fc
      .tuple(fc.nat({ max: line.length - 1 }), fc.integer({ min: 1, max: line.length }), arbCase)
      .map(([from, size, recase]) => ({ lines, phrase: recase(line.slice(from, from + size)) }));
  })
  .filter(({ phrase }) => phrase.trim().length > 0);

describe("searching the text of saved reports, over generated reports and phrases", () => {
  it("places a hit on the first line that holds the phrase, whatever the letter case of either (fix 86c8bfc01)", () => {
    const db = freshDb();
    try {
      seedMetrics(db);
      const h = createHandlers(db, { now: () => T });
      let n = 0;
      fc.assert(
        fc.property(arbReport, ({ lines, phrase }) => {
          const text = lines.join("\n");
          const sha = (n++).toString(16).padStart(64, "0");
          const review = h.ingestOcr({ sha, source: "text", items: [], text, at: T, tz: 480, dated: true });
          const rows = [{ metric: GLUCOSE, start_ms: T, tz_min: 480, value: 97, unit: "mg/dL" }];
          const { importId } = h.confirmReview({ importId: review.importId, rows, text });
          try {
            const low = phrase.trim().toLowerCase();
            const hits = searchReports(db, phrase);
            expect(hits.map((x) => x.line)).toEqual([lines.findIndex((l) => l.toLowerCase().includes(low)) + 1]);
            expect(hits[0]?.snippet.toLowerCase()).toContain(low);
          } finally {
            h.eraseBatch({ importId });
          }
        }),
        { numRuns: 100 },
      );
    } finally {
      db.close();
    }
  });
});
