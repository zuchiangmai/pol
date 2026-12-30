import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { DIET_CODES, DIET_PREFIX, NUTRIENTS, type Nutrient } from "../metrics/diet.ts";
import type { Db } from "./engine.ts";
import { utf8Cmp } from "./utf8.ts";
import { begin, finish, MAX_TIME_MS, parseMeta, type SourceSpec } from "./write.ts";

export const MEAL_TABLES = ["meal", "meal_item", "meal_nutrient"] as const;
export const PERIODS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type Period = (typeof PERIODS)[number];

type Detail = Record<string, unknown>;

export interface MealItemIn {
  dish: string | null;
  name: string;
  portions: number;
  detail?: Detail | null;
  nutrients: Readonly<Record<string, number>>;
}

export interface MealIn {
  id: string;
  revision: number;
  voided: boolean;
  start_ms: number;
  tz_min: number;
  day: string;
  period: Period | null;
  detail?: Detail | null;
  items: readonly MealItemIn[];
}

export interface MealItem {
  dish: string | null;
  name: string;
  portions: number;
  detail: Detail;
  per: Partial<Record<Nutrient, number>>;
}

export interface Meal {
  key: string;
  day: string;
  start_ms: number;
  tz_min: number;
  period: Period | null;
  out: boolean;
  detail: Detail;
  items: MealItem[];
}

export interface MealImport {
  written: number;
  rejected: number;
}

const MAX_ITEMS = 200;
const MAX_TEXT = 500;
const MAX_DETAIL = 10_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const bits = new DataView(new ArrayBuffer(8));
const real = (n: number): string => {
  bits.setFloat64(0, n === 0 ? 0 : n);
  return bits.getBigUint64(0).toString(16).padStart(16, "0");
};
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => utf8Cmp(a, b))
            .map(([k, x]) => [k, sorted(x)]),
        )
      : v;

function canonical(m: MealIn): string {
  return JSON.stringify([
    m.revision,
    m.voided ? 1 : 0,
    m.start_ms,
    m.tz_min,
    m.day,
    m.period,
    sorted(m.detail ?? null),
    m.items.map((i) => [
      i.dish,
      i.name,
      real(i.portions),
      sorted(i.detail ?? null),
      Object.entries(i.nutrients)
        .sort(([a], [b]) => utf8Cmp(a, b))
        .map(([code, amount]) => [code, real(amount)]),
    ]),
  ]);
}

const whole = (n: unknown, lo: number, hi: number): boolean => Number.isSafeInteger(n) && (n as number) >= lo && (n as number) <= hi;
const words = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= MAX_TEXT;
const detailOk = (d: Detail | null | undefined): boolean =>
  d == null || (typeof d === "object" && !Array.isArray(d) && JSON.stringify(d).length <= MAX_DETAIL);
const realDay = (d: string): boolean => {
  if (!DAY.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
};

export function validMeal(m: MealIn, known: { has(code: string): boolean }): boolean {
  return (
    words(m.id) &&
    whole(m.revision, 0, Number.MAX_SAFE_INTEGER) &&
    whole(m.start_ms, 0, MAX_TIME_MS) &&
    whole(m.tz_min, -840, 840) &&
    realDay(m.day) &&
    (m.period === null || PERIODS.includes(m.period)) &&
    detailOk(m.detail) &&
    m.items.length <= MAX_ITEMS &&
    (m.voided || m.items.length > 0) &&
    m.items.every(
      (i) =>
        (i.dish === null || words(i.dish)) &&
        words(i.name) &&
        i.portions > 0 &&
        i.portions < 1e6 &&
        detailOk(i.detail) &&
        Object.entries(i.nutrients).every(([code, a]) => known.has(code) && a >= 0 && a < 1e9),
    )
  );
}

const hasMealTables = (db: Db, schema = "main"): boolean =>
  db.all(`SELECT 1 FROM ${schema}.sqlite_schema WHERE type = 'table' AND name = 'meal'`).length > 0;

const hasMeals = (db: Db, schema = "main"): boolean =>
  hasMealTables(db, schema) && db.all(`SELECT 1 FROM ${schema}.meal LIMIT 1`).length > 0;

const nutrientIds = (db: Db): Map<string, number> =>
  new Map(
    db
      .all<{ id: number; code: string }>("SELECT id, code FROM metric WHERE code GLOB ?", [`${DIET_PREFIX}*`])
      .map((r) => [r.code, Number(r.id)]),
  );

interface Held extends MealIn {
  row: number;
  source: number;
  import: number;
}

const obj = (s: string | null): Detail | null => (s === null ? null : (JSON.parse(s) as Detail));

function readMeals(db: Db, schema: string, where = "true", args: Array<string | number> = []): Held[] {
  const list = db.all<{
    id: number;
    source_id: number;
    external_id: string;
    revision: number;
    voided: number;
    start_ms: number;
    tz_min: number;
    day: string;
    period: Period | null;
    import_id: number;
    detail: string | null;
  }>(
    `SELECT id, source_id, external_id, revision, voided, start_ms, tz_min, day, period, import_id, detail FROM ${schema}.meal m WHERE ${where}`,
    args,
  );
  const out = new Map<number, Held>();
  for (const r of list)
    out.set(Number(r.id), {
      row: Number(r.id),
      source: Number(r.source_id),
      import: Number(r.import_id),
      id: r.external_id,
      revision: Number(r.revision),
      voided: Number(r.voided) === 1,
      start_ms: Number(r.start_ms),
      tz_min: Number(r.tz_min),
      day: r.day,
      period: r.period,
      detail: obj(r.detail),
      items: [],
    });
  if (!out.size) return [];
  const lines = new Map<string, Record<string, number>>();
  for (const r of db.all<{ meal_id: number; line: number; dish: string | null; name: string; portions: number; detail: string | null }>(
    `SELECT i.meal_id, i.line, i.dish, i.name, i.portions, i.detail FROM ${schema}.meal_item i JOIN ${schema}.meal m ON m.id = i.meal_id
      WHERE ${where} ORDER BY i.meal_id, i.line`,
    args,
  )) {
    const nutrients: Record<string, number> = {};
    lines.set(`${r.meal_id}/${r.line}`, nutrients);
    (out.get(Number(r.meal_id))?.items as MealItemIn[] | undefined)?.push({
      dish: r.dish,
      name: r.name,
      portions: Number(r.portions),
      detail: obj(r.detail),
      nutrients,
    });
  }
  for (const r of db.all<{ meal_id: number; line: number; code: string; amount: number }>(
    `SELECT n.meal_id, n.line, t.code, n.amount FROM ${schema}.meal_nutrient n JOIN ${schema}.meal m ON m.id = n.meal_id
       JOIN ${schema}.metric t ON t.id = n.metric_id WHERE ${where}`,
    args,
  )) {
    const at = lines.get(`${r.meal_id}/${r.line}`);
    if (at) at[r.code] = Number(r.amount);
  }
  return [...out.values()];
}

function deleteMeals(db: Db, where: string, args: Array<string | number>): number {
  const ids = `SELECT id FROM meal WHERE ${where}`;
  db.exec(`DELETE FROM meal_nutrient WHERE meal_id IN (${ids})`, args);
  db.exec(`DELETE FROM meal_item WHERE meal_id IN (${ids})`, args);
  db.exec(`DELETE FROM meal WHERE ${where}`, args);
  return Number(db.all<{ n: number }>("SELECT changes() AS n")[0]?.n ?? 0);
}

export const dropMeals = (db: Db, importId: number): number => deleteMeals(db, "import_id = ?", [importId]);

export const ownsMeals = (db: Db, importId: number): boolean =>
  db.all("SELECT 1 FROM meal WHERE import_id = ? LIMIT 1", [importId]).length > 0;

const text = (d: Detail | null | undefined): string | null => (d && Object.keys(d).length ? JSON.stringify(sorted(d)) : null);

function put(db: Db, m: MealIn, source: number, importId: number, metric: ReadonlyMap<string, number>): void {
  deleteMeals(db, "source_id = ? AND external_id = ?", [source, m.id]);
  db.exec(
    `INSERT INTO meal (source_id, external_id, revision, voided, start_ms, tz_min, day, period, import_id, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [source, m.id, m.revision, m.voided ? 1 : 0, m.start_ms, m.tz_min, m.day, m.period, importId, text(m.detail)],
  );
  const id = Number(db.all<{ id: number }>("SELECT id FROM meal WHERE source_id = ? AND external_id = ?", [source, m.id])[0]?.id);
  for (const [line, i] of m.items.entries()) {
    db.exec("INSERT INTO meal_item (meal_id, line, dish, name, portions, detail) VALUES (?, ?, ?, ?, ?, ?)", [
      id,
      line,
      i.dish,
      i.name,
      i.portions,
      text(i.detail),
    ]);
    for (const [code, amount] of Object.entries(i.nutrients))
      db.exec("INSERT INTO meal_nutrient (meal_id, line, metric_id, amount) VALUES (?, ?, ?, ?)", [
        id,
        line,
        metric.get(code) as number,
        amount,
      ]);
  }
}

const bare = (d: Detail | null | undefined): Detail | null => (d && Object.keys(d).length ? d : null);
const tidy = (m: MealIn): MealIn => ({
  ...m,
  detail: bare(m.detail),
  items: m.voided ? [] : m.items.map((i) => ({ ...i, detail: bare(i.detail) })),
});

const parserNo = (parser: string): number => Number(/\/(\d+)$/.exec(parser)?.[1] ?? 0);
const asOfNo = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function importMeals(
  db: Db,
  a: { source: SourceSpec; parser: string; asOf: number; meals: readonly MealIn[] },
  opts: { now?: number } = {},
): MealImport {
  return db.tx(() => {
    const known = nutrientIds(db);
    const held = new Map(
      readMeals(db, "main", "m.source_id = (SELECT id FROM source WHERE connector = ? AND external_id = ?)", [
        a.source.connector,
        a.source.externalId,
      ]).map((m) => [m.id, m]),
    );
    const from = new Map(
      db
        .all<{ id: number; parser: string; meta: string | null }>(
          "SELECT id, parser, meta FROM import WHERE id IN (SELECT import_id FROM meal)",
        )
        .map((r) => [Number(r.id), { parser: parserNo(r.parser), asOf: asOfNo(parseMeta(r.meta).as_of) }]),
    );
    const mine = parserNo(a.parser);
    const take = new Map<string, MealIn>();
    let rejected = 0;
    for (const raw of a.meals) {
      if (!validMeal(raw, known)) {
        rejected++;
        continue;
      }
      const m = tidy(raw);
      const twin = take.get(m.id);
      if (twin && twin.revision >= m.revision) continue;
      const old = held.get(m.id);
      if (old) {
        if (m.revision < old.revision) continue;
        if (m.revision === old.revision) {
          const was = from.get(old.import) ?? { parser: 0, asOf: 0 };
          if (was.parser > mine) continue;
          if (was.parser === mine && (canonical(m) === canonical(old) || a.asOf <= was.asOf)) continue;
        }
      }
      take.set(m.id, m);
    }
    if (!take.size) return { written: 0, rejected };
    const { importId } = begin(db, a.source, a.parser);
    const source = Number(db.all<{ source_id: number }>("SELECT source_id FROM import WHERE id = ?", [importId])[0]?.source_id);
    db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ as_of: a.asOf }), importId]);
    for (const m of take.values()) put(db, m, source, importId, known);
    finish(db, importId, opts);
    return { written: take.size, rejected };
  });
}

function later(a: MealIn, aUid: string, b: MealIn, bUid: string): boolean {
  if (a.revision !== b.revision) return a.revision > b.revision;
  if (a.voided !== b.voided) return a.voided;
  return (utf8Cmp(aUid, bUid) || utf8Cmp(canonical(a), canonical(b))) > 0;
}

export function mergeMeals(db: Db, schema: string): number {
  if (!hasMeals(db, schema)) return 0;
  const known = nutrientIds(db);
  const toImport = new Map(
    db
      .all<{ p: number; l: number; source: number; uid: string }>(
        "SELECT mi.p, mi.l, i.source_id AS source, i.uid FROM merge_import mi JOIN import i ON i.id = mi.l",
      )
      .map((r) => [Number(r.p), { id: Number(r.l), source: Number(r.source), uid: r.uid }]),
  );
  const toSource = new Map(db.all<{ p: number; l: number }>("SELECT p, l FROM merge_source").map((r) => [Number(r.p), Number(r.l)]));
  const shared = new Set(
    db
      .all<{ code: string }>("SELECT m.code FROM merge_metric mm JOIN metric m ON m.id = mm.l WHERE m.code GLOB ?", [`${DIET_PREFIX}*`])
      .map((r) => r.code),
  );
  const usable = new Map([...known].filter(([code]) => shared.has(code)));
  const uidOf = new Map(
    db
      .all<{ id: number; uid: string }>("SELECT id, uid FROM import WHERE id IN (SELECT import_id FROM meal)")
      .map((r) => [Number(r.id), r.uid]),
  );
  const held = new Map(readMeals(db, "main").map((m) => [`${m.source}/${m.id}`, { m: m as MealIn, uid: uidOf.get(m.import) ?? "" }]));
  let refused = 0;
  for (const raw of readMeals(db, schema)) {
    const imp = toImport.get(raw.import);
    if (!imp) continue;
    if (toSource.get(raw.source) !== imp.source || !validMeal(raw, usable)) {
      refused++;
      continue;
    }
    const m = tidy(raw);
    const key = `${imp.source}/${m.id}`;
    const old = held.get(key);
    if (old && !later(m, imp.uid, old.m, old.uid)) continue;
    put(db, m, imp.source, imp.id, usable);
    held.set(key, { m, uid: imp.uid });
  }
  return refused;
}

export function mealLines(db: Db): Array<{ importId: number; line: string }> {
  if (!hasMeals(db)) return [];
  return readMeals(db, "main").map((m) => ({ importId: m.import, line: `m ${JSON.stringify(m.id)} ${canonical(m)}` }));
}

export function dropEmptyMealTables(db: Db, schema: string): void {
  if (hasMeals(db, schema)) return;
  for (const t of [...MEAL_TABLES].reverse()) db.exec(`DROP TABLE IF EXISTS ${schema}."${t}"`);
}

export function copyMeals(db: Db, importId: number, to: string): void {
  if (!hasMealTables(db)) return;
  const own = "(SELECT id FROM main.meal WHERE import_id = ?)";
  db.exec(`INSERT INTO ${to}.meal SELECT * FROM main.meal WHERE import_id = ?`, [importId]);
  db.exec(`INSERT INTO ${to}.meal_item SELECT * FROM main.meal_item WHERE meal_id IN ${own}`, [importId]);
  db.exec(`INSERT INTO ${to}.meal_nutrient SELECT * FROM main.meal_nutrient WHERE meal_id IN ${own}`, [importId]);
}

const mealKey = (connector: string, account: string, order: string): string =>
  bytesToHex(sha256(utf8ToBytes(JSON.stringify([connector, account, order]))));

export const outKey = (key: string): string => `meal.out.${key}`;

const SHORT = new Map(NUTRIENTS.map((n) => [DIET_CODES[n], n]));

export const newestFirst = (a: Meal, b: Meal): number =>
  a.day < b.day ? 1 : a.day > b.day ? -1 : b.start_ms - a.start_ms || utf8Cmp(a.key, b.key);

export const shownMeal = (m: MealIn, key: string, out: boolean): Meal => ({
  key,
  day: m.day,
  start_ms: m.start_ms,
  tz_min: m.tz_min,
  period: m.period,
  out,
  detail: m.detail ?? {},
  items: m.items.map((i) => {
    const per: MealItem["per"] = {};
    for (const [code, amount] of Object.entries(i.nutrients)) {
      const n = SHORT.get(code);
      if (n) per[n] = amount;
    }
    return { dish: i.dish, name: i.name, portions: i.portions, detail: i.detail ?? {}, per };
  }),
});

export function mealsOf(db: Db, a: { from?: string } = {}): Meal[] {
  const sources = new Map(
    db
      .all<{ id: number; connector: string; external_id: string }>(
        "SELECT id, connector, external_id FROM source WHERE id IN (SELECT source_id FROM meal)",
      )
      .map((s) => [Number(s.id), s]),
  );
  const out = new Set(
    db.all<{ key: string }>("SELECT key FROM setting WHERE key GLOB 'meal.out.*' AND value IS NOT NULL").map((r) => r.key),
  );
  return readMeals(db, "main", "m.voided = 0 AND m.day >= ?", [a.from ?? ""])
    .map((m) => {
      const s = sources.get(m.source);
      const key = mealKey(s?.connector ?? "", s?.external_id ?? "", m.id);
      return shownMeal(m, key, out.has(outKey(key)));
    })
    .sort(newestFirst);
}

export const mealAccounts = (db: Db): string[] =>
  db
    .all<{ account: string }>("SELECT external_id AS account FROM source WHERE id IN (SELECT source_id FROM meal WHERE voided = 0)")
    .map((r) => r.account);

export const lastMealDay = (db: Db): string | null =>
  db.all<{ day: string | null }>("SELECT max(day) AS day FROM meal WHERE voided = 0")[0]?.day ?? null;

export const mealKeysOf = (db: Db, connector: string, account?: string): string[] =>
  db
    .all<{ account: string; order: string }>(
      `SELECT s.external_id AS account, m.external_id AS "order" FROM meal m JOIN source s ON s.id = m.source_id WHERE s.connector = ? AND s.external_id = coalesce(?, s.external_id)`,
      [connector, account ?? null],
    )
    .map((r) => mealKey(connector, r.account, r.order));
