// pol: the merge cases shared with the health desktop app (fixtures/merge/, copied from that repository; its loader is
// crates/health-core/tests/merge_fixtures.rs and this one follows it). Each case builds two databases from rows given
// by identity, exchanges plain copies for `rounds` rounds (a ← b and b ← a from copies taken before either merge),
// requires a to equal `expect` and b to equal `expect_b` or `expect`, checks daily against a full rebuild, and merges
// once more both ways without change.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { rebuildAllDaily } from "../src/client/lib/health/db/daily.ts";
import { mergeAttached } from "../src/client/lib/health/db/merge.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { sameUnit } from "../src/client/lib/health/ocr/unit.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const NOW = 1_795_176_000_000;
const HERE = join(import.meta.dirname, "fixtures", "merge");
const DESKTOP = join(import.meta.dirname, "..", "..", "..", "..", "health", "crates", "health-core", "tests", "fixtures", "merge");

type Typed = { t: "integer" | "real" | "text" | "null"; v?: number | string };
interface Rows {
  metrics?: { code: string; name: string; unit: string; agg: string }[];
  sources?: { connector: string; external_id: string; name: string; priority: number; set_at?: string; set_by?: string }[];
  imports?: {
    uid: string;
    connector: string;
    external_id: string;
    status: string;
    blob?: string | null;
    /** meta.file (R6b), always compared */
    file?: string | null;
    /** built as given when present, else from the rows; compared only with check_spans */
    span?: Record<string, [number, number]>;
  }[];
  obs?: {
    code: string;
    connector: string;
    external_id: string;
    start_ms: number;
    uid: string;
    end_ms?: number | null;
    tz_min: number;
    value: Typed;
    detail?: string | null;
  }[];
  corrections?: { code: string; connector: string; external_id: string; start_ms: number; at: string; value: Typed }[];
  genotypes?: { uid: string; chrom: string; pos: number; rsid?: number | null; genotype: string }[];
  texts?: { uid: string; text: string }[];
  aliases?: { alias: string; unit: string; code: string }[];
}
interface Case {
  name: string;
  about?: string;
  a: Rows;
  b: Rows;
  expect: Rows;
  expect_b?: Rows;
  rounds?: number;
  check_spans?: boolean;
}

const dir = mkdtempSync(join(tmpdir(), "pol-merge-fixtures-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const one = <T>(db: NodeDb, sql: string, p: unknown[]): T => {
  const r = db.all<Record<string, T>>(sql, p as never)[0];
  if (!r) throw new Error(`none: ${sql} ${JSON.stringify(p)}`);
  return Object.values(r)[0] as T;
};
const metricId = (db: NodeDb, code: string) => Number(one<number>(db, "SELECT id FROM metric WHERE code = ?", [code]));
const sourceId = (db: NodeDb, c: string, e: string) =>
  Number(one<number>(db, "SELECT id FROM source WHERE connector = ? AND external_id = ?", [c, e]));
const importId = (db: NodeDb, uid: string) => Number(one<number>(db, "SELECT id FROM import WHERE uid = ?", [uid]));

/** A typed value as SQL: the binding stores integral numbers as INTEGER, so a REAL goes through CAST */
const typed = (v: Typed): [string, unknown[]] =>
  v.t === "real" ? ["CAST(? AS REAL)", [v.v]] : v.t === "null" ? ["NULL", []] : ["?", [v.v]];

function build(db: NodeDb, rows: Rows): void {
  /* the catalog first, as a new profile has it; then the case's own measures, in its order */
  seedMetrics(db);
  for (const m of rows.metrics ?? [])
    db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, ?, ?)", [m.code, m.name, m.unit, m.agg]);
  for (const s of rows.sources ?? []) {
    const meta: Record<string, string> = {};
    if (s.set_at !== undefined) meta.set_at = s.set_at;
    if (s.set_by !== undefined) meta.set_by = s.set_by;
    db.exec("INSERT INTO source (connector, external_id, name, priority, meta) VALUES (?, ?, ?, ?, ?)", [
      s.connector,
      s.external_id,
      s.name,
      s.priority,
      Object.keys(meta).length ? JSON.stringify(meta) : null,
    ]);
  }
  for (const i of rows.imports ?? []) {
    const span: Record<string, [number, number]> = {};
    if (i.span) for (const [code, v] of Object.entries(i.span)) span[String(metricId(db, code))] = v;
    else
      for (const o of (rows.obs ?? []).filter((o) => o.uid === i.uid)) {
        const k = String(metricId(db, o.code));
        const c = span[k];
        span[k] = c ? [Math.min(c[0], o.start_ms), Math.max(c[1], o.start_ms)] : [o.start_ms, o.start_ms];
      }
    const m: Record<string, unknown> = i.status === "review" ? { candidates: { items: [] } } : { span };
    if (i.file) m.file = i.file;
    const meta = i.status === "erased" ? null : JSON.stringify(m);
    db.exec("INSERT INTO import (uid, source_id, parser, blob, status, meta) VALUES (?, ?, 'fixture', ?, ?, ?)", [
      i.uid,
      sourceId(db, i.connector, i.external_id),
      i.blob ?? null,
      i.status,
      meta,
    ]);
  }
  for (const o of rows.obs ?? []) {
    const [v, vp] = typed(o.value);
    db.exec(
      `INSERT INTO observation (metric_id, start_ms, source_id, end_ms, tz_min, value, import_id, detail) VALUES (?, ?, ?, ?, ?, ${v}, ?, ?)`,
      [
        metricId(db, o.code),
        o.start_ms,
        sourceId(db, o.connector, o.external_id),
        o.end_ms ?? null,
        o.tz_min,
        ...vp,
        importId(db, o.uid),
        o.detail ?? null,
      ] as never,
    );
  }
  for (const k of rows.corrections ?? []) {
    const [v, vp] = typed(k.value);
    db.exec(`INSERT INTO correction (metric_id, source_id, start_ms, at, value) VALUES (?, ?, ?, CAST(? AS INTEGER), ${v})`, [
      metricId(db, k.code),
      sourceId(db, k.connector, k.external_id),
      k.start_ms,
      k.at,
      ...vp,
    ] as never);
  }
  for (const g of rows.genotypes ?? [])
    db.exec("INSERT INTO genotype (import_id, chrom, pos, rsid, genotype) VALUES (?, ?, ?, ?, ?)", [
      importId(db, g.uid),
      g.chrom,
      g.pos,
      g.rsid ?? null,
      g.genotype,
    ]);
  for (const t of rows.texts ?? []) db.exec("INSERT INTO report_text (rowid, text) VALUES (?, ?)", [importId(db, t.uid), t.text]);
  for (const a of rows.aliases ?? [])
    db.exec("INSERT INTO metric_alias (alias, unit, metric_id) VALUES (?, ?, ?)", [a.alias, a.unit, metricId(db, a.code)]);
  rebuildAllDaily(db, { now: NOW });
}

const n = (v: unknown) => (typeof v === "bigint" ? Number(v) : (v as number));
const typedOf = (t: string, v: unknown): Typed =>
  t === "null" ? { t: "null" } : { t: t as Typed["t"], v: t === "text" ? String(v) : n(v) };
const by =
  (...k: string[]) =>
  (x: Record<string, unknown>, y: Record<string, unknown>) => {
    for (const f of k) {
      const a = x[f] as string | number;
      const b = y[f] as string | number;
      if (a !== b) return a < b ? -1 : 1;
    }
    return 0;
  };

/** The tables by identity, with absent optional fields as null, sorted, as the desktop's loader compares them */
function canonical(r: Rows, spans: boolean) {
  return {
    sources: (r.sources ?? [])
      .map((s) => ({ ...s, set_at: s.set_at ?? null, set_by: s.set_by ?? null }))
      .sort(by("connector", "external_id")),
    imports: (r.imports ?? [])
      .map((i) => ({
        uid: i.uid,
        connector: i.connector,
        external_id: i.external_id,
        status: i.status,
        blob: i.blob ?? null,
        file: i.file ?? null,
        ...(spans && i.status === "done" ? { span: i.span ?? {} } : {}),
      }))
      .sort(by("uid")),
    obs: (r.obs ?? [])
      .map((o) => ({ ...o, end_ms: o.end_ms ?? null, detail: o.detail ?? null }))
      .sort(by("code", "connector", "external_id", "start_ms")),
    corrections: (r.corrections ?? []).slice().sort(by("code", "connector", "external_id", "start_ms")),
    genotypes: (r.genotypes ?? []).map((g) => ({ ...g, rsid: g.rsid ?? null })).sort(by("uid", "chrom", "pos")),
    texts: (r.texts ?? []).slice().sort(by("uid")),
    aliases: (r.aliases ?? []).slice().sort(by("alias", "unit")),
  };
}

function dump(db: NodeDb, spans: boolean) {
  const all = (sql: string) => db.all<Record<string, unknown>>(sql);
  const codeOf = (id: string) => String(one<string>(db, "SELECT code FROM metric WHERE id = ?", [Number(id)]));
  const rows: Rows = {
    sources: all("SELECT connector, external_id, name, priority, meta FROM source").map((s) => {
      const m = s.meta ? (JSON.parse(String(s.meta)) as Record<string, unknown>) : {};
      return {
        connector: String(s.connector),
        external_id: String(s.external_id),
        name: String(s.name),
        priority: n(s.priority),
        ...(typeof m.set_at === "string" ? { set_at: m.set_at } : {}),
        ...(typeof m.set_by === "string" ? { set_by: m.set_by } : {}),
      };
    }),
    imports: all(
      "SELECT i.uid, s.connector, s.external_id, i.status, i.blob, i.meta FROM import i JOIN source s ON s.id = i.source_id WHERE i.status IN ('done', 'review', 'erased')",
    ).map((i) => {
      const m = i.meta ? (JSON.parse(String(i.meta)) as { span?: Record<string, [number, number]>; file?: unknown }) : {};
      const span = m.span ?? {};
      return {
        uid: String(i.uid),
        connector: String(i.connector),
        external_id: String(i.external_id),
        status: String(i.status),
        blob: (i.blob as string | null) ?? null,
        ...(typeof m.file === "string" ? { file: m.file } : {}),
        span: Object.fromEntries(Object.entries(span).map(([k, v]) => [codeOf(k), v])),
      };
    }),
    obs: all(`SELECT m.code, s.connector, s.external_id, o.start_ms, i.uid, o.end_ms, o.tz_min, typeof(o.value) AS t, o.value, o.detail
        FROM observation o JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id JOIN import i ON i.id = o.import_id`).map(
      (o) => ({
        code: String(o.code),
        connector: String(o.connector),
        external_id: String(o.external_id),
        start_ms: n(o.start_ms),
        uid: String(o.uid),
        end_ms: o.end_ms == null ? null : n(o.end_ms),
        tz_min: n(o.tz_min),
        value: typedOf(String(o.t), o.value),
        detail: (o.detail as string | null) ?? null,
      }),
    ),
    corrections: all(`SELECT m.code, s.connector, s.external_id, k.start_ms, CAST(k.at AS TEXT) AS at, typeof(k.value) AS t, k.value
        FROM correction k JOIN metric m ON m.id = k.metric_id JOIN source s ON s.id = k.source_id`).map((k) => ({
      code: String(k.code),
      connector: String(k.connector),
      external_id: String(k.external_id),
      start_ms: n(k.start_ms),
      at: String(k.at),
      value: typedOf(String(k.t), k.value),
    })),
    genotypes: all("SELECT i.uid, g.chrom, g.pos, g.rsid, g.genotype FROM genotype g JOIN import i ON i.id = g.import_id").map((g) => ({
      uid: String(g.uid),
      chrom: String(g.chrom),
      pos: n(g.pos),
      rsid: g.rsid == null ? null : n(g.rsid),
      genotype: String(g.genotype),
    })),
    texts: all("SELECT i.uid, t.text FROM report_text t JOIN import i ON i.id = t.rowid").map((t) => ({
      uid: String(t.uid),
      text: String(t.text),
    })),
    aliases: all("SELECT a.alias, a.unit, m.code FROM metric_alias a JOIN metric m ON m.id = a.metric_id").map((a) => ({
      alias: String(a.alias),
      unit: String(a.unit),
      code: String(a.code),
    })),
  };
  return canonical(rows, spans);
}

const dailyRows = (db: NodeDb) =>
  db
    .all<Record<string, unknown>>(
      "SELECT metric_id, day, source_id, n, quote(sum) AS s, quote(min) AS lo, quote(max) AS hi, seconds FROM daily ORDER BY 1, 2, 3",
    )
    .map((r) => JSON.stringify(r, (_, v) => (typeof v === "bigint" ? String(v) : v)));

let copies = 0;
function plainCopy(db: NodeDb): string {
  const f = join(dir, `copy-${copies++}.db`);
  db.exec("VACUUM INTO ?", [f]);
  return f;
}
function mergeFile(db: NodeDb, file: string): void {
  db.exec("ATTACH DATABASE ? AS plain", [file]);
  try {
    mergeAttached(db, "plain", { now: NOW });
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

const OWN_CASES = ["01-r1-equal-uid.json", "23-r14-row-checks.json", "24-r15-correction-values.json"];

const files = readdirSync(HERE)
  .filter((f) => f.endsWith(".json") && f !== "units.json")
  .sort();

describe("merge cases shared with the desktop app", () => {
  it("has the cases", () => expect(files.length).toBeGreaterThan(0));

  for (const f of files) {
    const c = JSON.parse(readFileSync(join(HERE, f), "utf8")) as Case;
    it(`${c.name}${c.about ? `: ${c.about}` : ""}`, () => {
      const a = freshDb(join(dir, `${c.name}-a.db`));
      const b = freshDb(join(dir, `${c.name}-b.db`));
      try {
        build(a, c.a);
        build(b, c.b);
        for (let round = 0; round < (c.rounds ?? 1); round++) {
          const a0 = plainCopy(a);
          const b0 = plainCopy(b);
          mergeFile(a, b0);
          mergeFile(b, a0);
        }
        const spans = !!c.check_spans;
        const want = canonical(c.expect, spans);
        expect(dump(a, spans), "a ← b").toEqual(want);
        expect(dump(b, spans), "b ← a").toEqual(c.expect_b ? canonical(c.expect_b, spans) : want);
        for (const d of [a, b]) {
          const before = dailyRows(d);
          rebuildAllDaily(d, { now: NOW });
          expect(dailyRows(d), "daily against a full rebuild").toEqual(before);
        }
        const a1 = plainCopy(a);
        const b1 = plainCopy(b);
        mergeFile(a, b1);
        mergeFile(b, a1);
        expect(dump(a, spans), "merging again a ← b").toEqual(want);
        expect(dump(b, spans), "merging again b ← a").toEqual(c.expect_b ? canonical(c.expect_b, spans) : want);
      } finally {
        a.close();
        b.close();
      }
    });
  }

  it("R4: unit pairs are the same unit, or not, as on the desktop (units.json)", () => {
    const { pairs } = JSON.parse(readFileSync(join(HERE, "units.json"), "utf8")) as { pairs: [string, string, boolean, string][] };
    expect(pairs.length).toBeGreaterThan(0);
    for (const [a, b, same, why] of pairs) expect(sameUnit(a, b), `${a} / ${b}: ${why}`).toBe(same);
  });

  it.skipIf(!existsSync(DESKTOP))("is the desktop's copy, unchanged, apart from the cases pre-pol now owns", () => {
    const ours = new Set(OWN_CASES);
    const theirs = readdirSync(DESKTOP)
      .filter((f) => f.endsWith(".json") && !ours.has(f))
      .sort();
    const mine = files.concat(existsSync(join(HERE, "units.json")) ? ["units.json"] : []).filter((f) => !ours.has(f));
    expect(mine.sort()).toEqual(theirs);
    for (const f of theirs) expect(readFileSync(join(HERE, f), "utf8"), f).toBe(readFileSync(join(DESKTOP, f), "utf8"));
  });
});
