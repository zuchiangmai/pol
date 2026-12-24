import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { listReports } from "../src/client/lib/health/db/ai-query.ts";
import { learnAliases, newMetricOf, type OcrCandidates } from "../src/client/lib/health/db/ocr.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { renamePending, saveReport } from "../src/client/ocr/ocr-flow.ts";
import { freshDb } from "./sqlite.ts";

const NOON = new Date(2026, 2, 23, 12).getTime();
const sha = (c: string) => c.repeat(64);

function device() {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => Date.now() });
  return { db, h };
}

type H = ReturnType<typeof device>["h"];

const rpcOf = (h: H) =>
  ({
    blobSeen: async (a: { sha: string }) => h.blobSeen(a),
    aliasCodes: async (a: Parameters<H["aliasCodes"]>[0]) => h.aliasCodes(a),
    ingestOcr: async (a: Parameters<H["ingestOcr"]>[0]) => h.ingestOcr(a),
    pendingOf: async (a: { sha: string }) => h.pendingOf(a),
    renameReview: async (a: Parameters<H["renameReview"]>[0]) => h.renameReview(a),
  }) as const;

const flow = (
  h: H,
  ai: { map: (asks: readonly { name: string }[]) => Promise<(string | null)[]>; check: () => Promise<boolean[]> } | null,
) => ({
  db: { rpc: rpcOf(h), longOp: <T>(f: () => Promise<T>) => f() },
  now: () => NOON,
  ai: ai && { map: ai.map, check: async (asks: readonly unknown[]) => asks.map(() => true) },
});

function ingest(h: H, file: string, items: { name: string; v: number; unit: string; named?: string; pre?: string }[]) {
  return h.ingestOcr({
    sha: file,
    source: "ai",
    items: items.map((x) => ({ ...x, text: `${x.name} ${x.v} ${x.unit}` })),
    text: "full text",
    at: NOON,
    tz: 480,
    dated: true,
  }).importId;
}

const shownValue = (h: H, code: string) => h.latest().find((r) => r.code === code)?.value;
const candidates = (h: H, id: number) => h.reviews().find((r) => r.importId === id)?.candidates as OcrCandidates | undefined;

const urine = [
  { name: "尿微量白蛋白", v: 10.45, unit: "mg/L", specimen: "urine" as const },
  { name: "肌酐(CREA.)", v: 53.61, unit: "mg/dL", specimen: "urine" as const },
  { name: "尿微量白蛋白/肌酐(ACR)", v: 19.49, unit: "mg/g", specimen: "urine" as const },
];
const got = { day: { y: 2026, m: 3, d: 23 }, text: "full text", turns: [], items: urine.map((x) => ({ ...x, text: x.name })) };
const picks: Record<string, string> = {
  尿微量白蛋白: "loinc:14957-5",
  "肌酐(CREA.)": "loinc:2161-8",
  "尿微量白蛋白/肌酐(ACR)": "loinc:14959-1",
};

describe("saving the settled rows of a report and leaving the rest for review", () => {
  it("puts the kept rows on the dashboard and moves the others to a report of their own that still names the file", () => {
    const { h } = device();
    const id = ingest(h, sha("a"), [
      { name: "葡萄糖", v: 97, unit: "mg/dL", named: "loinc:2345-7" },
      { name: "某项", v: 1, unit: "U/L" },
    ]);
    const res = h.confirmReview({
      importId: id,
      rows: [{ metric: "loinc:2345-7", start_ms: NOON, tz_min: 480, value: 97, unit: "mg/dL" }],
      text: "full text",
      strict: true,
      noOverwrite: true,
      keep: [0],
    });
    expect(res.written).toBe(1);
    expect(shownValue(h, "loinc:2345-7")).toBe(97);
    expect(h.pendingOf({ sha: sha("a") })).toEqual([res.rest]);
    expect(candidates(h, res.rest as number)?.items.map((x) => x.name)).toEqual(["某项"]);
    expect(h.blobKept({ sha: sha("a") })).toBe(true);
    expect(h.blobSeen({ sha: sha("a") })).toBe(true);
    h.discardReview({ importId: res.rest as number });
    expect(shownValue(h, "loinc:2345-7")).toBe(97);
    expect(h.pendingOf({ sha: sha("a") })).toEqual([]);
  });

  it("keeps both of two reports from one day that differ, showing the later one, and stores a photographed-again report once", () => {
    const { h, db } = device();
    const save = (file: string, v: number) =>
      h.confirmReview({
        importId: ingest(h, file, [{ name: "葡萄糖", v, unit: "mg/dL", named: "loinc:2345-7" }]),
        rows: [{ metric: "loinc:2345-7", start_ms: NOON, tz_min: 480, value: v, unit: "mg/dL" }],
        strict: true,
        noOverwrite: true,
      });
    save(sha("a"), 97);
    save(sha("b"), 110);
    expect(shownValue(h, "loinc:2345-7")).toBe(110);
    save(sha("c"), 110);
    const kept = db.all<{ value: number }>(
      "SELECT o.value FROM observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = 'loinc:2345-7' ORDER BY o.start_ms",
    );
    expect(kept.map((r) => r.value)).toEqual([97, 110]);
  });
});

describe("renumbering a report as it is saved or dropped", () => {
  it("does not check every reading against the report, and turns key checks back on", () => {
    const { h, db } = device();
    const keys = () => Number(db.all<{ foreign_keys: number }>("PRAGMA foreign_keys")[0]?.foreign_keys);
    const during: number[] = [];
    const exec = db.exec;
    db.exec = (sql, params) => {
      if (/^UPDATE import SET status = '(running|erased)'/.test(sql)) during.push(keys());
      exec(sql, params);
    };
    const id = ingest(h, sha("a"), [
      { name: "葡萄糖", v: 97, unit: "mg/dL", named: "loinc:2345-7" },
      { name: "某项", v: 1, unit: "U/L" },
    ]);
    const res = h.confirmReview({
      importId: id,
      rows: [{ metric: "loinc:2345-7", start_ms: NOON, tz_min: 480, value: 97, unit: "mg/dL" }],
      strict: true,
      noOverwrite: true,
      keep: [0],
    });
    h.discardReview({ importId: res.rest as number });
    expect(during).toEqual([0, 0]);
    expect(keys()).toBe(1);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(shownValue(h, "loinc:2345-7")).toBe(97);
    expect(() => h.confirmReview({ importId: res.importId, rows: [] })).toThrow(/import_state/);
    expect(keys()).toBe(1);
  });
});

describe("the indicator a row starts with", () => {
  it("takes the model's lean over the lexicon's own match when they differ, still for the person to confirm", () => {
    const { h } = device();
    const id = ingest(h, sha("d"), [{ name: "肌酐(CREA.)", v: 53.61, unit: "mg/dL", pre: "loinc:2161-8" }]);
    const [row] = candidates(h, id)?.items ?? [];
    expect([row?.code, row?.guess]).toEqual(["loinc:2161-8", true]);
  });
});

describe("sending a report again while it waits for review", () => {
  it("names it again with the model, so the settled rows can be saved, and works offline the first time", async () => {
    const { h } = device();
    const offline = { map: async () => Promise.reject(new TypeError("Failed to fetch")), check: async () => [] };
    const first = await saveReport(flow(h, offline), { sha: sha("e"), scan: true }, got);
    expect(first.ok && !!first.unnamed).toBe(true);
    const id = first.ok ? first.importId : -1;
    expect(candidates(h, id)?.items.filter((x) => x.code && !x.guess)).toEqual([]);
    const again = await saveReport(
      flow(h, { map: async (asks) => asks.map((a) => picks[a.name] ?? null), check: async () => [] }),
      {
        sha: sha("e"),
        scan: true,
      },
      got,
    );
    expect(again).toEqual({ ok: false, code: "dup" });
    const named = await renamePending(
      flow(h, { map: async (asks) => asks.map((a) => picks[a.name] ?? null), check: async () => [] }),
      sha("e"),
      got,
    );
    expect(named.ids).toEqual([id]);
    expect(candidates(h, id)?.items.map((x) => [x.code, !!x.guess])).toEqual([
      ["loinc:14957-5", false],
      ["loinc:2161-8", false],
      ["loinc:14959-1", false],
    ]);
  });
});

describe("what the review found", () => {
  const glucose = (v: number, extra: Record<string, unknown> = {}) => ({
    metric: "loinc:2345-7",
    start_ms: NOON,
    tz_min: 480,
    value: v,
    unit: "mg/dL",
    ...extra,
  });

  it("refuses a waiting part's row on the metric another part of the same file already saved", () => {
    const { h } = device();
    const id = ingest(h, sha("f"), [
      { name: "葡萄糖", v: 97, unit: "mg/dL", named: "loinc:2345-7" },
      { name: "餐后2小时血糖", v: 150, unit: "mg/dL" },
    ]);
    const { rest } = h.confirmReview({ importId: id, rows: [glucose(97)], strict: true, noOverwrite: true, keep: [0] });
    expect(() => h.confirmReview({ importId: rest as number, rows: [glucose(150)], strict: true, noOverwrite: true })).toThrow(/conflict/);
    expect(shownValue(h, "loinc:2345-7")).toBe(97);
    expect(h.pendingOf({ sha: sha("f") })).toEqual([rest]);
  });

  it("keeps a value printed with a comparator beside the same number printed plain", () => {
    const { h } = device();
    const save = (file: string, row: ReturnType<typeof glucose>) =>
      h.confirmReview({
        importId: ingest(h, file, [{ name: "葡萄糖", v: 90, unit: "mg/dL" }]),
        rows: [row],
        strict: true,
        noOverwrite: true,
      });
    save(sha("1"), glucose(90));
    expect(save(sha("2"), glucose(90, { detail: { comparator: "<" } })).written).toBe(1);
  });

  it("drops the saved report again when a photo of it adds nothing, so sending it later is not called kept", () => {
    const { h } = device();
    const save = (file: string) =>
      h.confirmReview({
        importId: ingest(h, file, [{ name: "葡萄糖", v: 97, unit: "mg/dL" }]),
        rows: [glucose(97)],
        strict: true,
        noOverwrite: true,
      });
    save(sha("3"));
    expect(save(sha("4")).written).toBe(0);
    expect(h.blobKept({ sha: sha("4") })).toBe(false);
    expect(h.blobSeen({ sha: sha("4") })).toBe(false);
  });

  it("keeps the settled picks when the model fails on a resend, and leaves rows that share a name to the person", async () => {
    const { h } = device();
    const named = { map: async (asks: readonly { name: string }[]) => asks.map((a) => picks[a.name] ?? null), check: async () => [] };
    const nodate = { ...got, day: null };
    const first = await saveReport(flow(h, named), { sha: sha("5"), scan: true }, nodate);
    const id = first.ok ? first.importId : -1;
    const before = candidates(h, id)?.items.map((x) => x.code);
    const offline = { map: async () => Promise.reject(new TypeError("Failed to fetch")), check: async () => [] };
    expect((await renamePending(flow(h, offline), sha("5"), nodate)).failed).toBeTruthy();
    expect(candidates(h, id)?.items.map((x) => x.code)).toEqual(before);

    const one = got.items[1] as (typeof got.items)[number];
    const twin = { ...got, items: [one, { ...one, v: 1.2 }] };
    const second = await saveReport(flow(h, null), { sha: sha("6"), scan: true }, twin);
    const twinId = second.ok ? second.importId : -1;
    const was = candidates(h, twinId)?.items.map((x) => x.code);
    await renamePending(flow(h, named), sha("6"), twin);
    expect(candidates(h, twinId)?.items.map((x) => x.code)).toEqual(was);
  });
});

describe("what the second review found", () => {
  const glucose = (v: number) => ({ metric: "loinc:2345-7", start_ms: NOON, tz_min: 480, value: v, unit: "mg/dL" });

  it("drops a row that repeats the value another part of the same file holds, instead of refusing it", () => {
    const { h } = device();
    const id = ingest(h, sha("7"), [
      { name: "葡萄糖", v: 97, unit: "mg/dL", named: "loinc:2345-7" },
      { name: "血糖", v: 97, unit: "mg/dL" },
    ]);
    const { rest } = h.confirmReview({ importId: id, rows: [glucose(97)], strict: true, noOverwrite: true, keep: [0] });
    expect(h.confirmReview({ importId: rest as number, rows: [glucose(97)], strict: true, noOverwrite: true }).written).toBe(0);
    expect(h.pendingOf({ sha: sha("7") })).toEqual([]);
  });

  it("links home to the report that was uploaded last, counting every part of it, and opens its largest part", () => {
    const { h } = device();
    const id = ingest(h, sha("8"), [
      { name: "葡萄糖", v: 97, unit: "mg/dL", named: "loinc:2345-7" },
      { name: "肌酐", v: 0.8, unit: "mg/dL", named: "loinc:2160-0" },
      { name: "某项", v: 1, unit: "mg/dL" },
    ]);
    const creat = { metric: "loinc:2160-0", start_ms: NOON, tz_min: 480, value: 0.8, unit: "mg/dL" };
    const { importId, rest } = h.confirmReview({ importId: id, rows: [glucose(97), creat], strict: true, noOverwrite: true, keep: [0, 1] });
    h.confirmReview({ importId: rest as number, rows: [{ ...glucose(1), metric: "loinc:1751-7", unit: "g/dL" }] });
    expect(h.counts().lab).toEqual({ importId, day: NOON, metrics: 3 });
  });

  it("keeps a row's settled pick when the model gives no pick for it on a resend", async () => {
    const { h } = device();
    const named = { map: async (asks: readonly { name: string }[]) => asks.map((a) => picks[a.name] ?? null), check: async () => [] };
    const nodate = { ...got, day: null };
    const first = await saveReport(flow(h, named), { sha: sha("9"), scan: true }, nodate);
    const id = first.ok ? first.importId : -1;
    const before = candidates(h, id)?.items.map((x) => x.code);
    await renamePending(
      flow(h, { map: async (asks: readonly unknown[]) => asks.map(() => null), check: async () => [] }),
      sha("9"),
      nodate,
    );
    expect(candidates(h, id)?.items.map((x) => x.code)).toEqual(before);
  });
});

describe("names learned from a report", () => {
  const items = [
    { name: "Creatinine", v: 120, unit: "mg/dL", panel: "Chemistry", specimen: "urine" as const, text: "" },
    { name: "Creatinine", v: 121, unit: "mg/dL", panel: "Urine chemistry", text: "" },
    { name: "Creatinine", v: 1.1, unit: "mg/dL", panel: "Chemistry", text: "" },
  ];

  it("in blood never file a urine row, and the other way round", () => {
    const { db, h } = device();
    learnAliases(db, [{ name: "Creatinine", unit: "mg/dL", code: "loinc:2160-0" }], 1n);
    expect(h.aliasCodes({ items })).toEqual([null, null, "loinc:2160-0"]);
    const named = items.map((x, i) => ({ ...x, named: i < 2 ? "loinc:2161-8" : "loinc:2160-0" }));
    const id = h.ingestOcr({ sha: sha("7"), source: "ai", items: named, text: "", at: NOON, tz: 480, dated: true }).importId;
    expect(candidates(h, id)?.items.map((x) => x.code)).toEqual(["loinc:2161-8", "loinc:2161-8", "loinc:2160-0"]);

    const stale = device();
    for (const alias of ["creatinine", "chemistry/creatinine"])
      stale.db.exec("INSERT INTO metric_alias (alias, unit, metric_id) SELECT ?, 'mg/dl', id FROM metric WHERE code = 'loinc:2161-8'", [
        alias,
      ]);
    expect(stale.h.aliasCodes({ items })).toEqual(["loinc:2161-8", null, null]);

    const other = device();
    learnAliases(other.db, [{ name: "Creatinine", unit: "mg/dL", specimen: "urine", code: "loinc:2161-8" }], 1n);
    expect(other.h.aliasCodes({ items: [{ name: "Creatinine", unit: "mg/dL" }] })).toEqual([null]);
    expect(other.h.aliasCodes({ items: [{ name: "Creatinine", unit: "mg/dL", specimen: "urine" }] })).toEqual(["loinc:2161-8"]);
  });
});

describe("the code of a test the catalogue does not have", () => {
  const code = (name: string, unit = "%") => newMetricOf({ name, unit, v: 1 }).code;

  it("differs when the names differ by a letter, mark or sign the code cannot hold", () => {
    const names = [
      "Globulin",
      "\u03b11-Globulin",
      "\u03b2-Globulin",
      "\u03b3-Globulin",
      "CD4",
      "CD4+",
      "CD4-",
      "\u0e19\u0e49\u0e33\u0e15\u0e32\u0e25",
      "\u0e01\u0e23\u0e14\u0e22\u0e39\u0e23\u0e34\u0e01",
      `${"long ".repeat(15)}a`,
      `${"long ".repeat(15)}b`,
    ];
    const codes = names.map((n) => code(n));
    expect(new Set(codes).size).toBe(names.length);
    for (const c of codes) expect(c).toMatch(/^x:ocr\/[a-z0-9-]{1,60}\.pct$/);
    expect(code("CD4\u2212")).toBe(code("CD4-"));
    const { h } = device();
    expect(() =>
      h.confirmReview({
        importId: ingest(h, sha("8"), [{ name: "x", v: 1, unit: "%" }]),
        rows: [],
        newMetrics: names.map((name) => newMetricOf({ name, unit: "%", v: 1 })),
      }),
    ).not.toThrow();
  });

  it("stays as it was for a name that folds without loss", () => {
    expect(code("RDW-SD", "fL")).toBe("x:ocr/rdw-sd.fl");
    expect(code("Hb A1c (NGSP)")).toBe("x:ocr/hb-a1c-ngsp.pct");
    expect(code("NEUT%", "")).toBe("x:ocr/neutpct");
    expect(code("Platelets*", "10^9/L")).toBe("x:ocr/platelets.10-9-l");
    expect(code("\u8840\u7cd6\uff08\u7a7a\u8179\uff09", "mmol/L")).toBe("x:ocr/\u8840\u7cd6-\u7a7a\u8179.mmol-l");
  });
});

it("a report's date for the assistant is its first reading", () => {
  const { db, h } = device();
  const importId = ingest(h, sha("9"), [{ name: "x", v: 1, unit: "%" }]);
  const row = (metric: string, start_ms: number) => ({ metric, start_ms, tz_min: 0, value: 5 });
  h.confirmReview({ importId, rows: [row("loinc:2345-7", NOON + 60_000), row("loinc:2093-3", NOON)], text: "report" });
  expect(listReports(db).map((r) => r.at)).toEqual([NOON]);
});
