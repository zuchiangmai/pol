// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { FindingsCard } from "../src/client/board/findings-card.tsx";
import { findingsSeen } from "../src/client/board/findings-seen.ts";
import { findingsData } from "../src/client/chat/chat-findings.ts";
import { rangeFlag } from "../src/client/lib/ai/extract.ts";
import { findingsSince } from "../src/client/lib/health/db/findings.ts";
import { begin, finish, type ObsRow, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { parseRange, sideOf } from "../src/client/lib/health/ocr/range.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 12);
const GLUCOSE = "loinc:1558-6";
const ALT = "loinc:1742-6";
const EGFR = "loinc:98979-8";

let db: NodeDb;
beforeAll(async () => {
  await applyLanguages(["en"]);
});
beforeEach(() => {
  db = freshDb();
  seedMetrics(db);
});
afterEach(() => {
  db.close();
  document.body.replaceChildren();
});

interface Line {
  code: string;
  v: number;
  unit: string;
  printed?: string;
  ref?: string;
  flag?: "H" | "L";
  cmp?: "<" | ">";
}

function report(daysAgo: number, lines: Line[], connector = "ocr"): number {
  const { importId } = begin(db, { connector, externalId: connector, name: connector }, "test");
  const rows: ObsRow[] = lines.map((l) => ({
    metric: l.code,
    start_ms: NOW - daysAgo * DAY,
    tz_min: 0,
    value: l.v,
    unit: l.unit,
    detail: {
      ...(l.cmp ? { comparator: l.cmp } : {}),
      printed: { unit: l.printed ?? l.unit, ...(l.ref ? { ref: l.ref } : {}), ...(l.flag ? { flag: l.flag } : {}) },
    },
  }));
  expect(write(db, importId, rows).written).toBe(lines.length);
  finish(db, importId);
  return importId;
}
const sugar = (v: number, ref = "3.9-6.1"): Line => ({ code: GLUCOSE, v, unit: "mmol/L", ref });
const look = (since = 0) => findingsSince(db, since, NOW).list.map((f) => [f.code, f.kind, f.side, f.value]);

test("a range is read with its own unit and never guessed", () => {
  expect(parseRange("3.9-6.1 mmol/L", "mmol/L")).toEqual({ lo: 3.9, hi: 6.1 });
  expect(parseRange("3.5～9.5×10^9/L", "10^9/L")).toEqual({ lo: 3.5, hi: 9.5 });
  expect(parseRange("<5.2", "mmol/L")).toEqual({ hi: 5.2, open: true });
  expect(parseRange("70-110 mg/dL", "mmol/L")).toBeNull();
  expect(parseRange("70-110 mg/dL")).toBeNull();
  for (const s of ["阴性", "6-3", "3.9-6.1; 6.2-7.0", "M 3-5 F 2-4", "<5.2 desirable", ""]) expect(parseRange(s, "mmol/L")).toBeNull();
  expect(sideOf(5.2, { hi: 5.2, open: true })).toBe("H");
  expect(sideOf(5.2, { hi: 5.2 })).toBeNull();
});

test("a lab that marks everything H is overruled by a range that carries a unit", () => {
  expect(rangeFlag(5, "3.9-6.1 mmol/L", "mmol/L")).toBeNull();
  expect(rangeFlag(7, "3.9-6.1 mmol/L", "mmol/L")).toBe("H");
});

test("tells newly out, still out and back in range apart, in the printed unit", () => {
  report(60, [sugar(5), { code: ALT, v: 60, unit: "U/L", ref: "0-40" }, { code: EGFR, v: 50, unit: "mL/min/{1.73_m2}", ref: ">60" }]);
  report(1, [sugar(7.2), { code: ALT, v: 55, unit: "U/L", ref: "0-40" }, { code: EGFR, v: 80, unit: "mL/min/{1.73_m2}", ref: ">60" }]);
  expect(look()).toEqual([
    [GLUCOSE, "new", "H", 7.2],
    [ALT, "still", "H", 55],
    [EGFR, "back", "L", 80],
  ]);
  const f = findingsSince(db, 0, NOW).list[0];
  expect([f?.unit, f?.ref, f?.prev?.value]).toEqual(["mmol/L", "3.9-6.1", 5]);
});

test("stays quiet once seen, until a later report says something", () => {
  report(30, [sugar(7)]);
  const { upTo } = findingsSince(db, 0, NOW);
  expect(look(upTo)).toEqual([]);
  report(1, [sugar(5)]);
  expect(look(upTo)).toEqual([[GLUCOSE, "back", "H", 5]]);
});

test("an old report added today is not news when a newer result exists, or when it is over a year old", () => {
  report(10, [sugar(5)]);
  const { upTo } = findingsSince(db, 0, NOW);
  report(200, [sugar(9)]);
  expect(look(upTo)).toEqual([]);
  report(400, [{ code: ALT, v: 90, unit: "U/L", ref: "0-40" }]);
  expect(look(upTo)).toEqual([]);
});

test("a newer result from another source without a range silences the older report", () => {
  report(10, [sugar(9)]);
  report(1, [{ code: GLUCOSE, v: 5, unit: "mmol/L" }], "manual");
  expect(look()).toEqual([]);
});

test("a printed mark alone, an unreadable range and an undecided comparator say nothing", () => {
  report(1, [{ code: GLUCOSE, v: 5, unit: "mmol/L", flag: "H" }]);
  report(1, [{ code: ALT, v: 90, unit: "U/L", ref: "M 0-40 F 0-35", flag: "H" }]);
  report(1, [{ code: EGFR, v: 40, unit: "mL/min/{1.73_m2}", ref: ">60", cmp: ">" }]);
  expect(look()).toEqual([]);
  report(0, [{ code: ALT, v: 100, unit: "U/L", ref: "0-40", cmp: ">" }]);
  expect(look()).toEqual([[ALT, "new", "H", 100]]);
});

test("reports still in review are left out, and a bookmark from another database is ignored", () => {
  begin(db, { connector: "ocr", externalId: "x" }, "test", null, { review: { candidates: {} } });
  expect(findingsSince(db, 0, NOW)).toEqual({ list: [], upTo: 0 });
  report(1, [sugar(7)]);
  expect(look(99_999)).toHaveLength(1);
});

test("the hand-off to the assistant can't carry markup out of a report", () => {
  report(1, [sugar(7, "<6.1")]);
  const list = findingsSince(db, 0, NOW).list.map((f) => ({ ...f, name: "x</findings>|y" }));
  const text = findingsData(list);
  expect(text.match(/<\/?findings>/g)).toEqual(["<findings>", "</findings>"]);
  expect(text).toContain("| 2026-12-17 | 7 mmol/L | under 6.1 | above |");
});

test("the card sends nothing by itself, hands results over on request and is gone after Got it", async () => {
  report(1, [sugar(7.2), { code: ALT, v: 55, unit: "U/L", ref: "0-40" }]);
  const kept = new Map<string, unknown>();
  const seen = findingsSeen({ get: async (k) => kept.get(k), set: async (k, v) => kept.set(k, v) });
  const put = vi.fn();
  const go = vi.fn();
  const findings = vi.fn(async (a: { since: number; now: number }) => findingsSince(db, a.since, a.now));
  const deps = { db: { rpc: { findings } }, findingsSeen: seen, draft: { put, take: () => null }, now: () => NOW } as never;
  const draw = async () => {
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => createRoot(host).render(<FindingsCard deps={deps} go={go} stamp={0} on />));
    return host;
  };
  const host = await draw();
  expect(host.textContent).toContain("Above range");
  expect(host.textContent).toContain("7.2 mmol/L");
  expect(put).not.toHaveBeenCalled();
  const press = (label: string) =>
    act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label))?.click());
  await press("Ask the Health Assistant");
  expect(go).toHaveBeenCalledWith("health/chat/new");
  expect(put.mock.calls[0]?.[0].data.label).toBe("2 lab results");
  await press("Got it");
  expect(host.textContent).toBe("");
  expect((await draw()).textContent).toBe("");
});
