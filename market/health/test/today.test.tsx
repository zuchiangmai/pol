import { applyLanguages } from "@pol/locale/words";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, test } from "vitest";
import { Today, tilesOf } from "../src/client/board/today.tsx";
import type { LatestRow } from "../src/client/lib/health/db/latest.ts";

beforeAll(() => applyLanguages(["en"]));

const NOW = new Date(2026, 11, 24, 12).getTime();
const row = (code: string, value: number | null, daysAgo = 0): LatestRow => ({
  code,
  name: code,
  unit: code === "x:recovery_score" ? "%" : "",
  agg: "instant",
  start_ms: new Date(2026, 11, 24 - daysAgo, 8).getTime(),
  end_ms: null,
  tz_min: 0,
  value,
  corrected: false,
  connector: "apple",
  externalId: "",
  sourceName: "",
});
const text = (rows: LatestRow[]) => renderToStaticMarkup(<Today tiles={tilesOf(rows)} now={NOW} />).replace(/<[^>]+>/g, "|");

test("only readings that exist get a tile, always in the same order", () => {
  expect(tilesOf([])).toEqual([]);
  const rows = [row("x:recovery_score", 76), row("loinc:29463-7", 60), row("loinc:55423-8", null), row("loinc:40443-4", 58)];
  expect(tilesOf(rows).map((x) => x.code)).toEqual(["loinc:40443-4", "x:recovery_score"]);
});

test("a reading from another day says its date, never today", () => {
  expect(text([row("loinc:55423-8", 8240)])).toMatch(/8,240.*Steps.*Today/);
  const old = text([row("loinc:55423-8", 8240, 3)]);
  expect(old).not.toContain("Today");
  expect(old).toContain("21");
});
