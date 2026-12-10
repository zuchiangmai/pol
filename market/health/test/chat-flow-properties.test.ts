import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { runTurn } from "../src/client/chat/chat-flow.ts";
import type { CallRequest, Receipt, Turn } from "../src/client/lib/ai/call.ts";
import type { ToolDb } from "../src/client/lib/ai/tools.ts";

const NOW = Date.UTC(2026, 11, 2, 4);
const OK: Receipt = { id: "rcpt-1", ok: true, checks: [] };
const turn = (o: Partial<Turn>): Turn => ({ content: "", reasoning: "", toolCalls: [], finish: "stop", ...o });

const arbTurn = fc
  .integer({ min: 0, max: 5 })
  .chain((rounds) => fc.record({ rounds: fc.constant(rounds), stopAt: fc.option(fc.integer({ min: 0, max: rounds }), { nil: null }) }));

describe("a turn the person stops, over generated tool rounds", () => {
  it("calls the model no more once stop was pressed, before the first call or while any tool runs, and ends as cancelled (fix d9d62aed0)", async () => {
    await fc.assert(
      fc.asyncProperty(arbTurn, async ({ rounds, stopAt }) => {
        const ctl = new AbortController();
        const calls: CallRequest[] = [];
        let tools = 0;
        if (stopAt === 0) ctl.abort();
        const db: ToolDb = {
          searchMetrics: async () => [],
          aiFindMetrics: async () => [],
          aiObservations: async () => [],
          aiSearchReports: async () => [],
          aiReadReport: async () => null,
          roomSeries: async () => [],
          libSearch: async () => [],
          libUsable: async () => false,
          libRead: async () => null,
          aiListReports: async () => {
            tools++;
            if (tools === stopAt) ctl.abort();
            return [];
          },
        };
        const ai = {
          call: async (req: CallRequest) => {
            calls.push(req);
            const more = calls.length <= rounds;
            return {
              turn: turn(
                more ? { toolCalls: [{ id: `c${calls.length}`, name: "list_reports", args: "{}" }] } : { content: "No saved reports." },
              ),
              receipt: OK,
            };
          },
        };
        const blocks = await runTurn({ ai, db, now: () => NOW }, [], "q", () => {}, ctl.signal);
        expect(calls).toHaveLength(stopAt === null ? rounds + 1 : stopAt);
        expect(tools).toBe(stopAt === null ? rounds : stopAt);
        expect(blocks.at(-1)).toEqual({ type: "end", reason: stopAt === null ? "done" : "cancelled" });
      }),
      { numRuns: 100 },
    );
  });
});
