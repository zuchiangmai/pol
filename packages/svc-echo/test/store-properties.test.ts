import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { fileEchoStateStore } from "../src/store.ts";

const CITY = "city";
const MONTH = "2026-12";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Damage = "none" | "garbage" | "cut" | "list" | "removed";
const damageArb = fc.constantFrom<Damage>("none", "garbage", "cut", "list", "removed");

function damage(file: string, how: Damage): void {
  if (how === "garbage") writeFileSync(file, "\u0000\u0001 not json");
  if (how === "cut") writeFileSync(file, '{"settings":{"perEvent":40,"perMonth":400},"usage":{"2026-12":');
  if (how === "list") writeFileSync(file, "[]");
  if (how === "removed") rmSync(file, { force: true });
}

test("a damaged state file never starts the month's count over: the calls used read back as last written or as written just before, or the store refuses with busy (fix 6d1a5958f)", () => {
  fc.assert(
    fc.property(fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 3 }), damageArb, damageArb, (calls, main, backup) => {
      const root = mkdtempSync(join(tmpdir(), "pol-echo-prop-"));
      dirs.push(root);
      const file = join(root, "echo", `${CITY}.json`);
      const first = fileEchoStateStore(root, CITY);
      const totals = calls.map((n) => first.addUsage(MONTH, n));
      const last = totals[totals.length - 1] as number;
      const before = totals.length > 1 ? (totals[totals.length - 2] as number) : undefined;
      damage(file, main);
      if (before !== undefined) damage(`${file}.bak`, backup);
      const backupReads = before !== undefined && backup === "none";
      const backupGone = before === undefined || backup === "removed";
      const warned: string[] = [];
      const again = fileEchoStateStore(root, CITY, undefined, (message) => warned.push(message));
      const read = (): number | string => {
        try {
          return again.usageOf(MONTH);
        } catch (err) {
          return (err as { word?: string }).word ?? String(err);
        }
      };
      if (main === "none") expect(read()).toBe(last);
      else if (backupReads) expect(read()).toBe(before);
      else if (main === "removed" && backupGone) expect(read()).toBe(0);
      else {
        expect(read()).toBe("busy");
        expect(() => again.addUsage(MONTH, 1)).toThrow();
        expect(warned.length).toBeGreaterThan(0);
      }
    }),
    { numRuns: 25 },
  );
});
