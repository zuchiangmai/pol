import type { Db } from "./engine.ts";

export type SettingValue = number | string | null;

const MAX_KEY = 80;
const MAX_TEXT = 10_000;
const MINUTES_PER_DAY = 1440;

const sourceRef = (v: SettingValue): boolean => {
  if (typeof v !== "string") return false;
  try {
    const p: unknown = JSON.parse(v);
    return Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200);
  } catch {
    return false;
  }
};
const minutes = (v: SettingValue): boolean => Number.isInteger(v) && (v as number) > 0 && (v as number) <= MINUTES_PER_DAY;

const oneOf =
  (...ok: string[]) =>
  (v: SettingValue): boolean =>
    typeof v === "string" && ok.includes(v);
const stamp = (v: SettingValue): boolean => Number.isSafeInteger(v) && (v as number) > 0;

const KEYS: Record<string, (v: SettingValue) => boolean> = {
  "sleep.source": sourceRef,
  "sleep.workdays": (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 127,
  "sleep.goal.min": minutes,
  "sleep.goal.max": minutes,
  "board.panel.cvd": oneOf("on", "off"),
  "board.order": (v) => typeof v === "string" && v.length <= 200 && /^[a-z]+(,[a-z]+)*$/.test(v),
  "cvd.region": (v) => typeof v === "string" && /^[A-Z]{2}$/.test(v),
  "cvd.cn.north": oneOf("north", "south", "unsure"),
  "cvd.cn.urban": oneOf("urban", "rural", "unsure"),
  "cvd.cn.chinese": oneOf("yes", "no", "unsure"),
  "cvd.nudge.add": stamp,
  "cvd.nudge.lpa": stamp,
  "cvd.nudge.bp": stamp,
  "cvd.nudge.flag": stamp,
  "stamp.seca": stamp,
  "stamp.dynamo": stamp,
  "stamp.fd": stamp,
  "stamp.bike": stamp,
};

const rises = (key: string): boolean => key.startsWith("stamp.");

const learned = (key: string): boolean => /^alias\.[0-9a-f]{64}$/.test(key);
const mealOut = (key: string): boolean => /^meal\.out\.[0-9a-f]{64}$/.test(key);
const metricCode = (v: SettingValue): boolean => typeof v === "string" && v.length > 0 && v.length <= 200;

export const hasSetting = (db: Db, schema = "main"): boolean =>
  db.all(`SELECT 1 FROM ${schema}.sqlite_schema WHERE type = 'table' AND name = 'setting'`).length > 0;

export function getSettings(db: Db, keys: readonly string[]): Record<string, SettingValue> {
  const out: Record<string, SettingValue> = {};
  for (const k of keys) out[k] = null;
  for (const r of db.all<{ key: string; value: SettingValue }>("SELECT key, value FROM setting")) if (r.key in out) out[r.key] = r.value;
  return out;
}

const fits = (key: string, value: SettingValue): boolean => {
  const ok = learned(key) ? metricCode : mealOut(key) ? (v: SettingValue) => v === 1 : KEYS[key];
  return !ok || value === null || ok(value);
};

export function setSetting(db: Db, key: string, value: SettingValue, at: bigint): void {
  if (!KEYS[key] && !learned(key) && !mealOut(key)) throw new RangeError("key");
  if (!fits(key, value)) throw new RangeError("value");
  db.exec(
    `INSERT INTO setting (key, at, value) VALUES (?, CAST(? AS INTEGER), ?)
     ON CONFLICT (key) DO UPDATE SET at = excluded.at, value = excluded.value ${rises(key) ? "WHERE excluded.value > setting.value" : ""}`,
    [key, at.toString(), value],
  );
}

const VALID = `length(key) <= ${MAX_KEY} AND key GLOB '[a-z0-9]*' AND key NOT GLOB '*[^a-z0-9._-]*'
  AND (typeof(value) <> 'text' OR length(value) <= ${MAX_TEXT})`;

export function mergeSetting(db: Db, schema: string, maxAt: string): void {
  if (!hasSetting(db, schema)) return;
  const refused = db
    .all<{ key: string; at: string; value: SettingValue }>(
      `SELECT key, CAST(at AS TEXT) AS at, value FROM ${schema}.setting WHERE at <= CAST(? AS INTEGER) AND ${VALID}`,
      [maxAt],
    )
    .filter((r) => !fits(r.key, r.value))
    .map((r) => `${r.key}@${r.at}`);
  const skip = refused.length ? `AND (key || '@' || CAST(at AS TEXT)) NOT IN (${refused.map(() => "?").join(", ")})` : "";
  db.exec(
    `INSERT INTO setting (key, at, value)
     SELECT key, at, value FROM ${schema}.setting WHERE at <= CAST(? AS INTEGER) AND ${VALID} ${skip}
     ON CONFLICT (key) DO UPDATE SET at = excluded.at, value = excluded.value
      WHERE CASE WHEN setting.key GLOB 'stamp.*' AND excluded.value <> setting.value THEN excluded.value > setting.value
        ELSE (excluded.at, excluded.value IS NOT NULL, typeof(excluded.value), coalesce(CAST(excluded.value AS TEXT), ''))
          > (setting.at, setting.value IS NOT NULL, typeof(setting.value), coalesce(CAST(setting.value AS TEXT), '')) END`,
    [maxAt, ...refused],
  );
}
