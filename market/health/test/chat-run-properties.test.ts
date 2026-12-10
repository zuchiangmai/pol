import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { addStep, type StepRow } from "../src/client/chat/chat-run.ts";
import type { Step } from "../src/client/lib/ai/protocol.ts";

const RANK: readonly Step["status"][] = ["info", "pass", "skip", "run", "fail"];
const rank = (s: Step["status"]): number => RANK.indexOf(s);
const worstOf = (list: readonly Step[]): Step["status"] =>
  list.reduce<Step["status"]>((a, s) => (rank(s.status) > rank(a) ? s.status : a), "info");

const fold = (steps: readonly Step[]): StepRow[] => steps.reduce<StepRow[]>(addStep, []);

const arbSettled = fc.constantFrom<Step["status"]>("info", "pass", "skip", "fail");
const arbReports = (ids: readonly string[], nodes: readonly (string | undefined)[]): fc.Arbitrary<Step[]> =>
  fc
    .array(fc.record({ id: fc.constantFrom(...ids), status: arbSettled, node: fc.constantFrom(...nodes) }), { minLength: 1, maxLength: 12 })
    .map((list) => list.map(({ id, status, node }, i) => ({ id, status, detail: `report ${i}`, ...(node ? { node } : {}) })));

const arbNodeReports = arbReports(["up-0", "up-5"], ["n1", "n2", "n3"]);
const arbPlainReports = arbReports(["attest", "custody"], [undefined]);

describe("verification steps as shown, over generated reports", () => {
  it("shows each check at the worst result any of its reports gave, per node and overall (fix 1b4a9ce2a)", () => {
    fc.assert(
      fc.property(fc.oneof(arbNodeReports, arbPlainReports), (steps) => {
        const rows = fold(steps);
        expect(rows.map((r) => r.id)).toEqual([...new Set(steps.map((s) => s.id))]);
        for (const row of rows) {
          const mine = steps.filter((s) => s.id === row.id);
          expect(row.status).toBe(worstOf(mine));
          for (const [node, status] of Object.entries(row.byNode ?? {})) {
            expect(status).toBe(worstOf(mine.filter((s) => s.node === node)));
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it("starts a check over when it runs again, so only the reports after the last run count (fix 1b4a9ce2a)", () => {
    fc.assert(
      fc.property(arbPlainReports, arbPlainReports, (before, after) => {
        const id = (after[0] as Step).id;
        const again: Step = { id, status: "run", detail: "again" };
        const row = fold([...before, again, ...after]).find((r) => r.id === id);
        expect(row?.status).toBe(worstOf(after.filter((s) => s.id === id)));
      }),
      { numRuns: 200 },
    );
  });

  it("shows what a report with the shown result said, never the words of a milder report after it (fix 25e0e640b)", () => {
    fc.assert(
      fc.property(fc.oneof(arbNodeReports, arbPlainReports), (steps) => {
        for (const row of fold(steps)) {
          const said = steps.filter((s) => s.id === row.id && s.status === row.status).map((s) => s.detail);
          expect(said).toContain(row.detail);
        }
      }),
      { numRuns: 200 },
    );
  });
});
