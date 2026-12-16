import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { AgentDb } from "../src/agent-db.ts";
import type { AgentEngine, LazySandboxPool, MemoryScope, MemorySlot, ToolPolicyBridge, TurnAuthCtx } from "../src/modules.ts";

test("the module contract imports nothing but contract types, so no module can import another through it", () => {
  const source = readFileSync(new URL("../src/modules.ts", import.meta.url), "utf8");
  const imports = source.split("\n").filter((line) => line.startsWith("import"));
  expect(imports.length).toBeGreaterThan(0);
  for (const line of imports) expect(line).toMatch(/^import type \{[^}]+\} from "@pol\/contract\/[a-z/]+";$/);
});

test("each module can be stood in for by its interface alone", async () => {
  const db = new AgentDb(":memory:");
  const ctx: TurnAuthCtx = {
    city: "did:zu:c",
    jobId: "job_1",
    scope: "city",
    ownerDid: "did:zu:c",
    askerDid: "did:zu:a",
    payerDid: "did:zu:c",
    isCoordinator: false,
  };
  const slot: MemorySlot = {
    id: "city",
    resolveScope: (turn) => (turn.scope === "city" && turn.isCoordinator ? { slot: "city", city: turn.city, ownerDid: turn.city } : null),
    getFrozenHotBlock: async (scope: MemoryScope) => {
      const rows = db.listMemories(scope);
      return { text: rows.map((row) => row.text).join("\n"), ids: rows.map((row) => row.id) };
    },
    mutate: async () => ({ ok: false, code: "denied", reason: "read only" }),
    searchCold: async (scope, query, limit) => db.searchMemories(scope, query, limit),
  };
  const tools: ToolPolicyBridge = {
    listAvailableTools: async () => [{ name: "events.list", description: "List events", effect: "read", inputSchema: {} }],
    invoke: async (_ctx, call) =>
      call.name === "bulletin.post"
        ? { kind: "needs_approval", callId: call.callId, preview: { title: "Post", summary: "One notice", input: "{}" } }
        : { kind: "ok", uiPayload: [], modelSummary: "0 events" },
  };
  const pool: LazySandboxPool = {
    acquire: async (jobId) => ({ jobId, vmName: "warm-1", acquiredAt: 0 }),
    checkpointAndPause: async () => null,
    release: async () => ({ vmUsedMs: 0 }),
  };
  const engine: Pick<AgentEngine, "recoverOnBoot"> = { recoverOnBoot: async () => undefined };

  expect(slot.resolveScope(ctx)).toBeNull();
  expect(slot.resolveScope({ ...ctx, isCoordinator: true })).toEqual({ slot: "city", city: "did:zu:c", ownerDid: "did:zu:c" });
  expect(await slot.getFrozenHotBlock({ slot: "city", city: "did:zu:c", ownerDid: "did:zu:c" })).toEqual({ text: "", ids: [] });
  expect((await tools.invoke(ctx, { callId: "c1", name: "bulletin.post", input: {} })).kind).toBe("needs_approval");
  expect(await pool.release("job_1")).toEqual({ vmUsedMs: 0 });
  await expect(engine.recoverOnBoot()).resolves.toBeUndefined();
  db.close();
});
