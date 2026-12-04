import { expect, test } from "vitest";
import { openDay } from "../src/client/lib/ev.ts";

test("a calendar opens on the latest day with material on or before today, whatever order the days came in", () => {
  expect(openDay(["2026-10-28", "2026-12-03", "2025-12-08", "2026-11-26"], "2026-12-04")).toBe("2026-12-03");
});

test("with only days still to come, it opens on the first of them", () => {
  expect(openDay(["2027-01-12", "2026-12-20"], "2026-12-04")).toBe("2026-12-20");
});

test("today itself counts as past, and no days give no day", () => {
  expect(openDay(["2026-12-04", "2026-12-05"], "2026-12-04")).toBe("2026-12-04");
  expect(openDay([], "2026-12-04")).toBeUndefined();
});
