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
const text = (rows: LatestRow[]) =>
  renderToStaticMarkup(<Today tiles={tilesOf(rows, [], "2026-12-24")} go={() => {}} now={NOW} />).replace(/<[^>]+>/g, "|");

test("only readings that exist get a tile, always in the same order", () => {
  expect(tilesOf([], [], "2026-12-24")).toEqual([]);
  const rows = [row("x:recovery_score", 76), row("loinc:29463-7", 60), row("loinc:55423-8", null), row("loinc:40443-4", 58)];
  expect(tilesOf(rows, [], "2026-12-24").map((x) => x.row.code)).toEqual(["loinc:40443-4", "x:recovery_score"]);
});

test("a reading from another day says its date, and one from today says nothing", () => {
  expect(text([row("loinc:40443-4", 58)])).not.toMatch(/Yesterday|Dec|24/);
  expect(text([row("loinc:40443-4", 58, 1)])).toContain("Yesterday");
  expect(text([row("loinc:40443-4", 58, 3)])).toContain("21");
});

test("the figure and its usual range come from the same days", () => {
  const days = Array.from({ length: 9 }, (_, i) => ({ code: "loinc:40443-4", day: `2026-12-${16 + i}`, value: 60 + i }));
  const html = renderToStaticMarkup(<Today tiles={tilesOf([row("loinc:40443-4", 99)], days, "2026-12-24")} go={() => {}} now={NOW} />);
  expect(html.replace(/<[^>]+>/g, "|")).toMatch(/Usually 61–66.*68/);
  expect(html).not.toContain("99");
});
