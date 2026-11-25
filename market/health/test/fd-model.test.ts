// pol: ForceDecks jumps grouped into times on the plates (fd-model.ts), the best jump of each, the comparison with the time
// before, and the database query that reads the jumps (handlers.fdTrials).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { FdTrial, LatestRow } from "../src/client/db/handlers.ts";
import { createHandlers } from "../src/client/db/handlers.ts";
import { bestOf, deltaOf, GAP_MS, sessionsOf, trendOf, withBestJump } from "../src/client/fd-model.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const H = "x:fd/cmj/jump_height_imp_mom";
const P = "x:fd/cmj/peak_power";
const T0 = Date.UTC(2026, 10, 25, 9, 0);
const MIN = 60_000;
const jump = (at: number, h: number | null, more: Record<string, number> = {}, device = "forcedecks-01", test = "cmj"): FdTrial => ({
  start_ms: at,
  tz_min: 480,
  device,
  test,
  values: { ...(h === null ? {} : { [H]: h }), ...more },
});

describe("times on the plates", () => {
  it("groups jumps of one device and test that follow each other within the gap, newest time first", () => {
    const s = sessionsOf([
      jump(T0, 20),
      jump(T0 + 2 * MIN, 24),
      /* just over the gap after the jump before: a new time on the plates */
      jump(T0 + 2 * MIN + GAP_MS + 1, 22),
      jump(T0 + 2 * MIN + GAP_MS + MIN, 21),
      jump(T0 + MIN, 30, {}, "forcedecks-02"),
      jump(T0 + 3 * MIN, 9, {}, "forcedecks-01", "sj"),
    ]);
    expect(s.map((x) => [x.device, x.test, x.trials.length])).toEqual([
      ["forcedecks-01", "cmj", 2],
      ["forcedecks-01", "sj", 1],
      ["forcedecks-02", "cmj", 1],
      ["forcedecks-01", "cmj", 2],
    ]);
    /* oldest first inside a time on the plates */
    expect(s[3]?.trials.map((t) => t.values[H])).toEqual([20, 24]);
    /* exactly the gap apart is still the same time */
    expect(sessionsOf([jump(T0, 1), jump(T0 + GAP_MS, 2)])).toHaveLength(1);
  });

  it("the best jump has the highest key figure, the earlier one on a tie, the last one when none has it", () => {
    expect(bestOf([jump(T0, 20), jump(T0 + 1, 24), jump(T0 + 2, 24)], "cmj")).toBe(1);
    expect(bestOf([jump(T0, null), jump(T0 + 1, null)], "cmj")).toBe(1);
    expect(bestOf([jump(T0, 3), jump(T0 + 1, 9)], "imtp")).toBe(1);
  });

  it("compares this time's best with the time before's best of the same test, and draws the trend from the bests", () => {
    const s = sessionsOf([
      jump(T0, 20, { [P]: 2000 }),
      jump(T0 + MIN, 25, { [P]: 1900 }),
      jump(T0 + 2 * GAP_MS, 22, { [P]: 2100 }),
      jump(T0 + 4 * GAP_MS, 30, { [P]: 2600 }),
      jump(T0 + 4 * GAP_MS + MIN, 9, {}, "forcedecks-01", "sj"),
    ]);
    const cmj = s.findIndex((x) => x.test === "cmj");
    /* 30 against the time before's best, 22 (not its latest jump) */
    expect(deltaOf(s, cmj, H)).toBe(8);
    expect(deltaOf(s, cmj, P)).toBe(500);
    expect(deltaOf(s, s.length - 1, H)).toBeNull();
    expect(trendOf(s, cmj, H).map((p) => p.v)).toEqual([25, 22, 30]);
    /* an SJ has nothing before it */
    expect(deltaOf(s, 0, "x:fd/sj/jump_height_imp_mom")).toBeNull();
  });

  it("puts the latest time's best jump on the home page's rows, leaving other rows as they are", () => {
    const s = sessionsOf([jump(T0, 20, { [P]: 2000 }), jump(T0 + MIN, 25, { [P]: 1900 })])[0];
    const row = (code: string, value: number, connector = "lab", externalId = "forcedecks-01"): LatestRow => ({
      code,
      name: code,
      unit: "cm",
      agg: "instant",
      start_ms: T0 + MIN,
      end_ms: null,
      tz_min: 480,
      value,
      corrected: false,
      connector,
      externalId,
      sourceName: "",
    });
    const out = withBestJump([row(H, 25), row(P, 1900), row("loinc:29463-7", 70, "manual", "")], s ? { ...s, best: 1 } : undefined);
    expect(out.map((r) => r.value)).toEqual([25, 1900, 70]);
    const best0 = withBestJump([row(H, 20), row(P, 1900)], s ? { ...s, best: 0 } : undefined);
    expect(best0.map((r) => [r.value, r.start_ms])).toEqual([
      [20, T0],
      [2000, T0],
    ]);
    expect(withBestJump([row(H, 20)], undefined)).toHaveLength(1);
  });
});

const root = mkdtempSync(join(tmpdir(), "pol-fd-model-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the jumps in the database", () => {
  it("reads each lab result with x:fd/ codes as one jump, by device and time, newest first, and nothing else", () => {
    const db = freshDb(join(root, "a.db"));
    seedMetrics(db);
    const h = createHandlers(db);
    const doc = (id: string, at: number, v: number) => ({
      v: 1,
      id,
      uid: "c".repeat(64),
      src: "lab:forcedecks-01",
      at,
      tz: 480,
      obs: [
        { code: H, v, u: "cm" },
        { code: P, v: 2000 + v, u: "W" },
      ],
    });
    expect(h.ingest({ doc: doc("a", T0, 20) }).outcome).not.toBe("review");
    h.ingest({ doc: doc("b", T0 + MIN, 24) });
    h.ingest({
      doc: {
        v: 1,
        id: "w",
        uid: "c".repeat(64),
        src: "lab:seca-mbca-01",
        at: T0,
        tz: 480,
        obs: [{ code: "loinc:29463-7", v: 70, u: "kg" }],
      },
    });
    const got = h.fdTrials();
    expect(got.map((t) => [t.device, t.test, t.start_ms, t.values[H], t.values[P]])).toEqual([
      ["forcedecks-01", "cmj", T0 + MIN, 24, 2024],
      ["forcedecks-01", "cmj", T0, 20, 2020],
    ]);
    db.close();
  });
});
