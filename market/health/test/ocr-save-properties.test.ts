import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import type { OcrCandidates } from "../src/client/lib/health/db/ocr.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const NOON = new Date(2026, 2, 23, 12).getTime();
const MINUTE = 60_000;
const GLUCOSE = "loinc:2345-7";

function device() {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => Date.now() });
  const codes = db
    .all<{ code: string }>("SELECT code FROM metric WHERE unit = 'mg/dL' AND agg = 'instant' AND code LIKE 'loinc:%' ORDER BY code LIMIT 6")
    .map((r) => r.code);
  return { db, h, codes };
}

type H = ReturnType<typeof device>["h"];
type Item = { name: string; v: number; unit: string; named?: string };

let files = 0;
const nextFile = () => (files++).toString(16).padStart(64, "0");

const ingest = (h: H, file: string, items: readonly Item[]) =>
  h.ingestOcr({
    sha: file,
    source: "ai",
    items: items.map((x) => ({ ...x, text: `${x.name} ${x.v} ${x.unit}` })),
    text: "full text",
    at: NOON,
    tz: 480,
    dated: true,
  }).importId;

const candidates = (h: H, id: number) => h.reviews().find((r) => r.importId === id)?.candidates as OcrCandidates | undefined;
const rowOf = (metric: string, value: number, cmp: string | null = null) => ({
  metric,
  start_ms: NOON,
  tz_min: 480,
  value,
  unit: "mg/dL",
  ...(cmp ? { detail: { comparator: cmp } } : {}),
});

describe("reports of one day saved beside each other, over generated reports", () => {
  const arbPrinted = fc.record({ value: fc.integer({ min: 90, max: 93 }), cmp: fc.constantFrom(null, null, "<", ">") });

  it("keeps every differing value once, in the order it first came, and stores nothing of a report that adds none (fix 3abfcc17e, fix 1b5dc2b57)", () => {
    fc.assert(
      fc.property(fc.array(arbPrinted, { minLength: 1, maxLength: 8 }), (reports) => {
        const { db, h } = device();
        try {
          const seen: string[] = [];
          for (const { value, cmp } of reports) {
            const file = nextFile();
            const res = h.confirmReview({
              importId: ingest(h, file, [{ name: "葡萄糖", v: value, unit: "mg/dL" }]),
              rows: [rowOf(GLUCOSE, value, cmp)],
              strict: true,
              noOverwrite: true,
            });
            const key = `${cmp ?? ""}${value}`;
            const fresh = !seen.includes(key);
            if (fresh) seen.push(key);
            expect(res.written).toBe(fresh ? 1 : 0);
            expect(h.blobKept({ sha: file })).toBe(fresh);
            expect(h.pendingOf({ sha: file })).toEqual([]);
          }
          const held = db.all<{ start_ms: number; value: number; cmp: string | null }>(
            `SELECT o.start_ms, o.value, json_extract(o.detail, '$.comparator') AS cmp
               FROM observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = ? ORDER BY o.start_ms`,
            [GLUCOSE],
          );
          expect(held.map((r) => `${r.cmp ?? ""}${r.value}`)).toEqual(seen);
          expect(held.map((r) => Number(r.start_ms))).toEqual(seen.map((_, i) => NOON + i * MINUTE));
        } finally {
          db.close();
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe("saving part of a report and leaving the rest for review, over generated reports", () => {
  const arbSplit = fc.integer({ min: 2, max: 6 }).chain((n) =>
    fc.record({
      n: fc.constant(n),
      keep: fc.subarray([...Array(n).keys()], { minLength: 1, maxLength: n - 1 }),
      noise: fc.array(fc.constantFrom(-1, n, n + 3, 0.5), { maxLength: 2 }),
      twice: fc.boolean(),
    }),
  );

  it("moves exactly the rows not kept to a report of their own that names the file, loses none, and counts both parts as one report (fix 3abfcc17e, fix 96f631cf7)", () => {
    fc.assert(
      fc.property(arbSplit, ({ n, keep, noise, twice }) => {
        const { db, h, codes } = device();
        try {
          expect(codes).toHaveLength(6);
          const file = nextFile();
          const items = Array.from({ length: n }, (_, i) => ({ name: `项目${i}`, v: 10 + i, unit: "mg/dL" }));
          const id = ingest(h, file, items);
          const rows = (list: readonly number[]) => list.map((i) => rowOf(codes[i] as string, 10 + i));
          const others = items.map((_, i) => i).filter((i) => !keep.includes(i));
          const first = h.confirmReview({
            importId: id,
            rows: rows(keep),
            strict: true,
            noOverwrite: true,
            keep: [...keep, ...noise, ...(twice ? keep : [])],
          });
          expect(first.written).toBe(keep.length);
          expect(h.pendingOf({ sha: file })).toEqual([first.rest]);
          expect(candidates(h, first.rest as number)?.items.map((x) => x.name)).toEqual(others.map((i) => `项目${i}`));
          expect(h.blobKept({ sha: file })).toBe(true);
          const second = h.confirmReview({ importId: first.rest as number, rows: rows(others), strict: true, noOverwrite: true });
          expect(second.written).toBe(others.length);
          expect(second.rest).toBeNull();
          expect(h.pendingOf({ sha: file })).toEqual([]);
          const shown = new Map(h.latest().map((r) => [r.code, r.value]));
          items.forEach((_, i) => {
            expect(shown.get(codes[i] as string)).toBe(10 + i);
          });
          const lab = h.counts().lab;
          expect(lab).toMatchObject({ day: NOON, metrics: n });
          const larger = keep.length > others.length ? first.importId : others.length > keep.length ? second.importId : lab?.importId;
          expect([first.importId, second.importId]).toContain(lab?.importId);
          expect(lab?.importId).toBe(larger);
        } finally {
          db.close();
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe("naming the rows of a waiting report again, over generated picks", () => {
  const NAMES = ["项目甲", "项目乙", "项目丙", "项目丁"];
  const arbRename = fc.record({
    items: fc.array(fc.record({ name: fc.constantFrom(...NAMES), settled: fc.option(fc.nat({ max: 2 }), { nil: null }) }), {
      minLength: 1,
      maxLength: 5,
    }),
    picks: fc.array(fc.record({ name: fc.constantFrom(...NAMES), named: fc.option(fc.integer({ min: 3, max: 5 }), { nil: null }) }), {
      maxLength: 5,
    }),
  });

  it("gives a row its new pick only when its name is on one row and one pick that names an indicator, and leaves every other row as it was (fix 1b5dc2b57, fix 96f631cf7)", () => {
    fc.assert(
      fc.property(arbRename, ({ items, picks }) => {
        const { db, h, codes } = device();
        try {
          const id = ingest(
            h,
            nextFile(),
            items.map((x, i) => ({
              name: x.name,
              v: 10 + i,
              unit: "mg/dL",
              ...(x.settled === null ? {} : { named: codes[x.settled] as string }),
            })),
          );
          const before = candidates(h, id)?.items ?? [];
          expect(before.map((x) => x.code)).toEqual(items.map((x) => (x.settled === null ? undefined : codes[x.settled])));
          h.renameReview({
            importId: id,
            picks: picks.map((p) => ({ name: p.name, ...(p.named === null ? {} : { named: codes[p.named] as string }) })),
          });
          const after = candidates(h, id)?.items ?? [];
          expect(after).toHaveLength(items.length);
          items.forEach((x, i) => {
            const mine = picks.filter((p) => p.name === x.name);
            const alone = items.filter((y) => y.name === x.name).length === 1;
            const pick = alone && mine.length === 1 ? (mine[0]?.named ?? null) : null;
            if (pick === null) expect(after[i]).toEqual(before[i]);
            else expect(after[i]).toEqual({ name: x.name, v: 10 + i, unit: "mg/dL", text: `${x.name} ${10 + i} mg/dL`, code: codes[pick] });
          });
        } finally {
          db.close();
        }
      }),
      { numRuns: 25 },
    );
  });
});
