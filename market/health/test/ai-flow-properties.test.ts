import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { AiClient } from "../src/client/ai/ai-client.ts";
import { createAiService } from "../src/client/ai/ai-flow.ts";
import type { Receipt, Turn } from "../src/client/lib/ai/call.ts";
import type { ChannelInfo } from "../src/client/lib/ai/protocol.ts";

const NOW = Date.UTC(2026, 11, 2, 4);
const INFO: ChannelInfo = {
  model: "phala/deepseek-v4.1-flash-1017-uncensored",
  at: NOW,
  notAfter: NOW + 3_600_000,
  composeHash: "e5",
  reviewed: true,
  source: "",
  gateway: [],
  pinned: [],
};
const OK: Receipt = { id: "rcpt-1", ok: true, checks: [] };
const turn = (o: Partial<Turn>): Turn => ({ content: "", reasoning: "", toolCalls: [], finish: "stop", ...o });

const arbUsage = fc.record({
  prompt: fc.integer({ min: 0, max: 5000 }),
  completion: fc.integer({ min: 0, max: 5000 }),
  cost: fc.integer({ min: 0, max: 40 }),
});

describe("the month's AI usage, over generated calls", () => {
  it("counts every call and adds up its tokens and cost, however many calls finish together (fix 5aedaf276)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.array(arbUsage, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 3 }), async (waves) => {
        const kept = new Map<string, unknown>();
        let key: { key: string; model: string } | null = null;
        const queue: { prompt: number; completion: number; cost: number }[] = [];
        const client: AiClient = {
          channel: async () => INFO,
          complete: async () => ({
            turn: turn({
              toolCalls: [{ id: "1", name: "ping", args: '{"ok":true}' }],
              usage: queue.shift() ?? { prompt: 0, completion: 0, cost: 0 },
            }),
            receipt: OK,
            info: INFO,
          }),
          jpeg: async () => "data:image/jpeg;base64,AA",
          last: () => null,
          close() {},
        };
        const s = createAiService({
          client,
          scratch: { get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v) },
          db: {
            aiKey: async () => key,
            aiSetKey: async (a) => {
              key = a.key ? { key: a.key, model: a.model } : null;
            },
          },
          now: () => NOW,
        });
        await s.saveKey("k-123456");
        const before = await s.usage();
        for (const wave of waves) {
          queue.push(...wave);
          await Promise.all(wave.map(() => s.call({ messages: [] })));
        }
        const all = waves.flat();
        const sum = (pick: (u: (typeof all)[number]) => number) => all.reduce((n, u) => n + pick(u), 0);
        expect(await s.usage()).toEqual({
          month: "2026-12",
          prompt: (before?.prompt ?? 0) + sum((u) => u.prompt),
          completion: (before?.completion ?? 0) + sum((u) => u.completion),
          cost: (before?.cost ?? 0) + sum((u) => u.cost),
          calls: (before?.calls ?? 0) + all.length,
        });
      }),
      { numRuns: 100 },
    );
  });
});
