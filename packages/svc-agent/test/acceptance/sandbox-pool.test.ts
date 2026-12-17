import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineCommands, s } from "@pol/app-kit";
import type { description } from "@pol/contract/svc/agent";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import type { ServiceClient, ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../src/agent-db.ts";
import { LocalDiskCheckpointStore } from "../../src/checkpoints.ts";
import { chargeSandbox, LazySandbox } from "../../src/lazy-sandbox.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../src/pi-models.ts";
import { PluginAgentTool } from "../../src/plugin-tools.ts";
import type { SandboxBackend } from "../../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";
import { ToolsPolicy } from "../../src/tools-policy.ts";
import { audit } from "./audit.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const CAROL = "did:zu:dddddddddddddddddddddddd";
const RATE = 30;

type Turn = () => AgentChatAnswer | Promise<AgentChatAnswer>;

const usage = { inputTokens: 6, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
const say = (text: string): AgentChatAnswer => ({ text, model: "mock-model", tokens: 10, usage, cut: false });
const call = (id: string, name: string, args: Record<string, unknown>): AgentChatAnswer => ({
  text: "",
  calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  model: "mock-model",
  tokens: 12,
  usage,
  cut: false,
});

function fakeCloud(clock: { now: number }) {
  const live = new Map<string, Map<string, string>>();
  const state = {
    acquires: 0,
    closes: 0,
    warmups: 0,
    exports: 0,
    imports: 0,
    allowNet: [] as (boolean | undefined)[],
    closedWhile: [] as string[],
  };
  const peek = { jobState: (_id: string): string => "" };
  const backend: SandboxBackend = {
    name: "fake",
    async ensureSession(id, _timeout, _signal, allowNet) {
      state.acquires++;
      state.allowNet.push(allowNet);
      live.set(id, new Map());
    },
    async exec(req) {
      const files = live.get(req.sessionId ?? "");
      if (!files) throw new Error("no session");
      clock.now += 2_500;
      const [verb, path, ...rest] = req.code.split(" ");
      if (verb === "write" && path) {
        files.set(path, rest.join(" "));
        return { stdout: `wrote ${path}`, stderr: "", exitCode: 0 };
      }
      if (verb === "cat" && path)
        return { stdout: files.get(path) ?? "", stderr: files.has(path) ? "" : "missing", exitCode: files.has(path) ? 0 : 1 };
      return { stdout: "ok", stderr: "", exitCode: 0 };
    },
    async exportWorkspace(id) {
      state.exports++;
      return new TextEncoder().encode(JSON.stringify([...(live.get(id) ?? new Map())]));
    },
    async importWorkspace(id, archive) {
      state.imports++;
      live.set(id, new Map(JSON.parse(new TextDecoder().decode(archive)) as [string, string][]));
    },
    async closeSession(id) {
      state.closes++;
      state.closedWhile.push(peek.jobState(id));
      live.delete(id);
    },
    async warmStandby() {
      state.warmups++;
    },
  };
  return { backend, state, peek };
}

function board() {
  const notes: string[] = [];
  const commands = defineCommands<
    { readonly list: Record<never, never>; readonly post: { readonly text: string } },
    { readonly list: { readonly notes: readonly string[] }; readonly post: { readonly posted: number } }
  >({
    list: {
      doc: "List notes posted on the board.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ notes: s.array(s.string()) }),
      run: async () => ({ ok: true, data: { notes: [...notes] } }),
    },
    post: {
      doc: "Post a note on the public board.",
      effect: "write",
      args: s.object({ text: s.string(400) }),
      ret: s.object({ posted: s.int() }),
      run: async ({ text }) => {
        notes.push(text);
        return { ok: true, data: { posted: notes.length } };
      },
    },
  });
  return { commands, notes };
}

function mount(turns: Turn[], idleMs?: number) {
  const root = mkdtempSync(join(tmpdir(), "pol-pool-"));
  const clock = { now: Date.UTC(2026, 11, 16, 4) };
  const now = () => clock.now;
  const quotaPath = join(root, "quota.db");
  const quota = new Quota({
    ledger: new QuotaLedger(quotaPath),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => [], aliases: () => new Map() },
    now,
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("missing ledger");
  ledger.configure({ key: CAROL, amount: 10_000_000, by: CITY, revision: 0 });
  ledger.bindPrice("sandbox", () => RATE);
  const cloud = fakeCloud(clock);
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root), now);
  cloud.peek.jobState = (id) => agentDb.getJob(id)?.state ?? "";
  const checkpoints = new LocalDiskCheckpointStore(root);
  const pool = new LazySandbox({
    backend: () => cloud.backend,
    db: agentDb,
    checkpoints,
    timeoutMs: () => 10_000,
    now,
    ...(idleMs !== undefined ? { idleMs } : {}),
  });
  const is = (did: string | undefined) => did === CAROL;
  const registry = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000, now }));
  const notes = board();
  for (const name of ["list", "post"] as const) {
    registry.register(
      new PluginAgentTool(CITY, {
        plugin: "board",
        name: `board_${name}`,
        who: "resident",
        capability: "records",
        command: notes.commands[name],
      }),
    );
  }
  let turn = 0;
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    metersAttempts: true,
    async chat(_req: AgentChatRequest) {
      const next = turns[turn++];
      if (!next) throw new Error(`unexpected model call ${turn}`);
      return next();
    },
  };
  const config = Config({});
  const { meter } = quota.register(agentMeter(config));
  const { provider, runner, engine } = agentProvider({
    city: CITY,
    store,
    agentDb,
    agentTools: new ToolsPolicy({ registry, is, sandbox: pool, now }),
    sandboxPool: pool,
    checkpoints,
    config,
    meter,
    ledger,
    tools: registry,
    keys: new KeyState("mock-pool"),
    is,
    getSandbox: () => cloud.backend,
    completer,
    now,
  });
  onTestFinished(() => {
    runner.dispose();
    agentDb.close();
    store.close();
    quota.ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const client = {
    call: (name: string, input: ValueMap) => provider.call(name, input, { asker: CAROL, to: CITY }),
  } as unknown as ServiceClient<typeof description>;
  const sandboxCharges = () => {
    const db = new DatabaseSync(quotaPath);
    try {
      return db.prepare("select payer, task, cost, units, state from ai_calls where service='sandbox' order by at").all();
    } finally {
      db.close();
    }
  };
  return { root, quotaPath, ledger, cloud, client, engine, agentDb, notes, sandboxCharges, clock };
}

const toolResults = (events: readonly { kind: string; data: string }[]) =>
  events.filter((ev) => ev.kind === "tool_result").map((ev) => JSON.parse(ev.data) as Record<string, unknown>);

test("five light turns of chat and plugin reads never borrow a cloud computer or charge for one", async () => {
  const turns: Turn[] = [];
  for (let i = 0; i < 5; i++)
    turns.push(
      () => call(`r${i}`, "board_list", {}),
      () => say(`Nothing new ${i}.`),
    );
  const h = mount(turns);
  for (let i = 0; i < 5; i++) {
    const { job } = await h.client.call("start", { scope: "self", ask: `What is on the board? ${i}` });
    await h.engine.idle();
    const got = await h.client.call("get", { job });
    expect(got.state).toBe("done");
    expect(got.trace).toMatchObject({ vmAcquired: false, vmUsedMs: 0, toolCalls: 1 });
  }
  expect(h.cloud.state).toMatchObject({ acquires: 0, closes: 0, warmups: 0 });
  expect(h.sandboxCharges()).toEqual([]);
});

test("a heavy tool borrows a computer only when first called, with no internet, and its seconds are billed to the payer", async () => {
  const h = mount([
    () => call("r1", "board_list", {}),
    () => call("h1", "sandbox_run", { code: "write slides.txt 12 pages" }),
    () => say("Converted."),
  ]);
  const { job } = await h.client.call("start", { scope: "self", ask: "Convert the slides" });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(got.state).toBe("done");
  const [read, heavy] = toolResults(got.events);
  expect(read).toMatchObject({ tool: "board_list", status: "ok" });
  expect(read?.vmAcquired).toBeUndefined();
  expect(heavy).toMatchObject({ tool: "sandbox_run", status: "ok", vmAcquired: true, raw: { exitCode: 0, stdout: "wrote slides.txt" } });
  expect(h.cloud.state).toMatchObject({ acquires: 1, closes: 1, warmups: 1, allowNet: [false] });
  expect(h.cloud.state.closedWhile).toEqual(["running"]);
  expect(got.trace).toMatchObject({ vmAcquired: true, vmUsedMs: 2_500 });
  expect(h.sandboxCharges()).toEqual([{ payer: CAROL, task: job, cost: 3 * RATE, units: 3, state: "settled" }]);
  expect(got.trace?.costMicros).toBeGreaterThanOrEqual(3 * RATE);
});

test("waiting for approval checkpoints and frees the computer, and a host-only write after approval borrows none", async () => {
  const h = mount([
    () => call("h1", "sandbox_run", { code: "write recap.md draft one" }),
    () => call("w1", "board_post", { text: "Recap is ready" }),
    () => say("Posted."),
  ]);
  const { job } = await h.client.call("start", { scope: "self", ask: "Write a recap and post it" });
  await vi.waitFor(async () => expect((await h.client.call("get", { job })).state).toBe("waiting_approval"));
  await h.engine.idle();
  expect(h.cloud.state).toMatchObject({ acquires: 1, closes: 1, exports: 1 });
  expect(h.agentDb.getJob(job)?.checkpointSeq).toBeGreaterThan(0);
  expect(h.agentDb.getJob(job)?.vmUsedMs).toBe(2_500);
  expect(h.sandboxCharges()).toHaveLength(1);

  await h.client.call("approve", { job, callId: "w1", allow: true });
  await h.engine.idle();
  expect((await h.client.call("get", { job })).state).toBe("done");
  expect(h.notes.notes).toEqual(["Recap is ready"]);
  expect(h.cloud.state).toMatchObject({ acquires: 1, closes: 1 });
  expect(h.sandboxCharges()).toHaveLength(1);
});

test("heavy work after an approval borrows a fresh computer and restores the checkpointed workspace", async () => {
  const h = mount([
    () => call("h1", "sandbox_run", { code: "write recap.md draft one" }),
    () => call("w1", "board_post", { text: "Recap is ready" }),
    () => call("h2", "sandbox_run", { code: "cat recap.md" }),
    () => say("Still there."),
  ]);
  const { job } = await h.client.call("start", { scope: "self", ask: "Write, post, then check the recap" });
  await vi.waitFor(async () => expect((await h.client.call("get", { job })).state).toBe("waiting_approval"));
  await h.engine.idle();
  await h.client.call("approve", { job, callId: "w1", allow: true });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(got.state).toBe("done");
  expect(toolResults(got.events).at(-1)).toMatchObject({
    tool: "sandbox_run",
    vmAcquired: true,
    raw: { exitCode: 0, stdout: "draft one" },
  });
  expect(h.cloud.state).toMatchObject({ acquires: 2, closes: 2, imports: 1 });
  expect(got.trace?.vmUsedMs).toBe(5_000);
  expect(h.sandboxCharges().map((row) => row.cost)).toEqual([3 * RATE, 3 * RATE]);
});

test("a computer left idle past the limit is checkpointed and returned, and the next heavy call restores it", async () => {
  const h = mount(
    [
      () => call("h1", "sandbox_run", { code: "write notes.md kept across a pause" }),
      async () => {
        await vi.waitFor(() => expect(h.cloud.state.closes).toBe(1));
        return call("h2", "sandbox_run", { code: "cat notes.md" });
      },
      () => say("Still there."),
    ],
    20,
  );
  const { job } = await h.client.call("start", { scope: "self", ask: "Write notes, think, then read them" });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(got.state).toBe("done");
  expect(toolResults(got.events).at(-1)).toMatchObject({ tool: "sandbox_run", vmAcquired: true, raw: { stdout: "kept across a pause" } });
  expect(h.cloud.state).toMatchObject({ acquires: 2, closes: 2, exports: 1, imports: 1 });
  expect(h.cloud.state.closedWhile).toEqual(["running", "running"]);
  expect(got.trace?.vmUsedMs).toBe(5_000);
  expect(h.sandboxCharges().map((row) => row.cost)).toEqual([5 * RATE]);
});

test("the monthly audit adds sandbox seconds to model, image and transcription costs with no account mismatches", async () => {
  const h = mount([]);
  const task = "job_audit";
  const paid = (id: string, service: string, cost: number) => {
    h.ledger.reserve({ id, payer: CAROL, service, purpose: service, task, provider: "test", ceiling: cost });
    h.ledger.settle(id, { cost, source: "provider", receipt: id });
  };
  paid("chat-1", "agent", 120);
  paid("image-1", "art", 400);
  paid("stt-1", "stt", 250);
  await chargeSandbox(h.ledger, CAROL, task, 61_001, "vm-1");
  expect(h.ledger.reports().taskTotal(CAROL, task)).toMatchObject({ spent: 120 + 400 + 250 + 62 * RATE });
  const report = audit({ city: CITY, month: "2026-12", quota: h.quotaPath, agent: agentDbPath(h.root), now: h.clock.now });
  expect(report.calendar).toMatchObject({ attempts: 4, net: 120 + 400 + 250 + 62 * RATE, accountMismatches: 0, overCeiling: 0 });
  expect(h.sandboxCharges()).toEqual([{ payer: CAROL, task, cost: 62 * RATE, units: 62, state: "settled" }]);
});
