import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { description } from "@pol/contract/svc/agent";
import { asObject, CityServiceHub, defaultCityRoutes, KeyState, memoryLimits, memoryQuota, Quota, QuotaLedger } from "@pol/svc-kit";
import type { ServiceClient, ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../src/agent-db.ts";
import type { ToolInvocation, ToolPolicyBridge } from "../../src/modules.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../src/pi-models.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const alice = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const carol = "did:zu:dddddddddddddddddddddddd";

type Turn = (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer;

const say = (text: string): AgentChatAnswer => ({ text, model: "mock-model", tokens: 10, usage: usage(6, 4), cut: false });

const callTool = (id: string, name: string, args: Record<string, unknown>): AgentChatAnswer => ({
  text: "",
  calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  model: "mock-model",
  tokens: 12,
  usage: usage(8, 4),
  cut: false,
});

function usage(inputTokens: number, outputTokens: number) {
  return { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
}

function scripted(turns: Turn[]) {
  const seen: AgentChatRequest[] = [];
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    metersAttempts: true,
    async chat(req) {
      seen.push(req);
      const turn = turns[seen.length - 1];
      if (!turn) throw new Error(`unexpected model call ${seen.length}`);
      return turn(req);
    },
  };
  return { completer, seen };
}

function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

function writeBridge(onWrite: () => Promise<void> | void = () => {}) {
  const writes: { key: string; by: string }[] = [];
  const bridge: ToolPolicyBridge = {
    async listAvailableTools() {
      return [{ name: "post_note", description: "Post a note to the city board.", effect: "write", inputSchema: { type: "object" } }];
    },
    async invoke(_ctx, call, opts): Promise<ToolInvocation> {
      if (!opts?.approved) {
        return {
          kind: "needs_approval",
          callId: call.callId,
          preview: { title: "Post a note", summary: String(asObject(call.input)?.text ?? ""), input: JSON.stringify(call.input) },
        };
      }
      writes.push({ key: opts.approved.idempotencyKey, by: opts.approved.approvedBy });
      await onWrite();
      return { kind: "ok", uiPayload: { posted: true, id: "note-1", body: asObject(call.input)?.text }, modelSummary: "Posted note-1." };
    },
  };
  return { bridge, writes };
}

interface MountOptions {
  readonly root: string;
  readonly completer: AgentCompleter;
  readonly bridge?: ToolPolicyBridge;
  readonly hub?: CityServiceHub;
  readonly quota?: Quota;
}

function mount(o: MountOptions) {
  const store = new AgentStore(agentDbPath(o.root));
  const agentDb = new AgentDb(agentSqlitePath(o.root));
  const config = Config({});
  const { meter } = (o.quota ?? memoryQuota(() => 500_000)).register(agentMeter(config));
  const { provider, runner, engine } = agentProvider({
    city,
    store,
    agentDb,
    config,
    meter,
    ...(o.quota?.ai ? { ledger: o.quota.ai } : {}),
    ...(o.hub ? { hub: o.hub } : {}),
    ...(o.bridge ? { agentTools: o.bridge } : {}),
    tools: new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000 })),
    keys: new KeyState("mock-engine"),
    is: (did, who) => (who === "coordinator" ? did === alice : did === alice || did === carol),
    getSandbox: () => undefined,
    completer: o.completer,
  });
  let closed = false;
  const unmount = () => {
    if (closed) return;
    closed = true;
    runner.dispose();
    agentDb.close();
    store.close();
  };
  onTestFinished(unmount);
  const client = (asker: string) =>
    ({ call: (call: string, input: ValueMap) => provider.call(call, input, { asker, to: city }) }) as unknown as ServiceClient<
      typeof description
    >;
  return { agentDb, engine, store, client, unmount, runner };
}

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "pol-engine-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const kinds = (events: readonly { kind: string }[]) => events.map((ev) => ev.kind);

const lastUserTexts = (req: AgentChatRequest | undefined) => (req?.messages ?? []).filter((m) => m.role === "user").map((m) => m.content);

test("a plain chat streams deltas, finishes without a cloud computer and lives only in agent.sqlite", async () => {
  const midway = gate();
  const { completer, seen } = scripted([
    async (req) => {
      req.onDelta?.("Hel");
      await midway.opened;
      req.onDelta?.("lo there");
      return say("Hello there");
    },
  ]);
  const h = mount({ root: tempRoot(), completer });
  const started = await h.client(carol).call("start", { scope: "self", ask: "Say hello" });
  expect(started).toMatchObject({ state: "queued", owner: carol, scope: "self", bot: "self-default" });
  await vi.waitFor(async () => expect((await h.client(carol).call("get", { job: started.job })).draftText).toBe("Hel"));
  const live = await h.client(carol).call("get", { job: started.job });
  expect(live).toMatchObject({ state: "running", pollMs: 150 });
  midway.open();
  await h.engine.idle();

  const done = await h.client(carol).call("get", { job: started.job });
  expect(done).toMatchObject({ state: "done", text: "Hello there", steps: 1, tokens: 10, model: "mock-model", pollMs: 0 });
  expect(done.draftText).toBeUndefined();
  expect(done.trace).toEqual({ usedMemoryIds: [], vmAcquired: false, vmUsedMs: 0, toolCalls: 0, costMicros: 0 });
  expect(kinds(done.events)).toEqual(["user", "assistant", "step", "done"]);
  const step = JSON.parse(done.events[2]?.data ?? "{}");
  expect(step).toMatchObject({ step: 1, inputTokens: 6, outputTokens: 4, tokens: 10, vmAcquired: false });
  expect(step.ttftMs).toBeGreaterThanOrEqual(0);
  expect(seen[0]?.messages.map((m) => m.role)).toEqual(["system", "user"]);
  expect(h.agentDb.getJob(started.job)).toMatchObject({ scope: "self", ownerDid: carol, payerDid: carol, state: "done" });
  expect(h.runner.list(carol, 10)).toEqual([]);

  const after = await h.client(carol).call("get", { job: started.job, after: 2 });
  expect(kinds(after.events)).toEqual(["step", "done"]);
  expect(await h.client(carol).call("start", { scope: "self", ask: "Say hello", id: "same" })).toMatchObject({ state: "queued" });
});

test("stop aborts the live model stream at once and no further model call is made", async () => {
  let aborted = false;
  const { completer, seen } = scripted([
    (req) =>
      new Promise<AgentChatAnswer>((_resolve, reject) => {
        req.onDelta?.("Thinking");
        req.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("stopped", "AbortError"));
        });
      }),
  ]);
  const h = mount({ root: tempRoot(), completer });
  const { job } = await h.client(carol).call("start", { scope: "self", ask: "Write a long essay" });
  await vi.waitFor(async () => expect((await h.client(carol).call("get", { job })).draftText).toBe("Thinking"));
  const startedAt = Date.now();
  expect(await h.client(carol).call("stop", { job })).toEqual({ job, state: "stopped" });
  await h.engine.idle();
  expect(Date.now() - startedAt).toBeLessThan(1000);
  expect(aborted).toBe(true);
  const got = await h.client(carol).call("get", { job });
  expect(got).toMatchObject({ state: "stopped", stopReason: "stopped by user", steps: 0 });
  expect(kinds(got.events)).toEqual(["user", "stopped"]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(seen).toHaveLength(1);
});

test("steer messages reach the next step in order and a follow-up waits for the turn to end", async () => {
  const toolRunning = gate();
  const release = gate();
  const bridge: ToolPolicyBridge = {
    async listAvailableTools() {
      return [{ name: "list_events", description: "List recent events.", effect: "read", inputSchema: { type: "object" } }];
    },
    async invoke() {
      toolRunning.open();
      await release.opened;
      return { kind: "ok", uiPayload: [{ id: "ev1", title: "Meetup" }], modelSummary: "1 event: Meetup." };
    },
  };
  const { completer, seen } = scripted([
    () => callTool("c1", "list_events", { limit: 5 }),
    () => say("Here is the shorter list."),
    () => say("Here it is in Thai."),
  ]);
  const h = mount({ root: tempRoot(), completer, bridge });
  const { job } = await h.client(alice).call("start", { scope: "city", ask: "List recent events" });
  await toolRunning.opened;
  await h.client(alice).call("say", { job, text: "steer one: only this week", mode: "steer" });
  await h.client(alice).call("say", { job, text: "steer two: keep it short", mode: "steer" });
  await h.client(alice).call("say", { job, text: "followup: now in Thai", mode: "followup" });
  release.open();
  await vi.waitFor(async () => expect((await h.client(alice).call("get", { job })).state).toBe("done"));
  await h.engine.idle();

  expect(seen).toHaveLength(3);
  const second = seen[1]?.messages ?? [];
  expect(second.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "user", "user"]);
  expect(lastUserTexts(seen[1])).toEqual(["List recent events", "steer one: only this week", "steer two: keep it short"]);
  expect(JSON.stringify(second)).not.toContain("followup");
  expect(lastUserTexts(seen[2]).at(-1)).toBe("followup: now in Thai");
  const got = await h.client(alice).call("get", { job });
  expect(got).toMatchObject({ owner: city, scope: "city", bot: "city-default", text: "Here it is in Thai.", steps: 3 });
  expect(kinds(got.events)).toEqual([
    "user",
    "assistant",
    "tool_call",
    "step",
    "tool_result",
    "steer",
    "steer",
    "assistant",
    "step",
    "user",
    "assistant",
    "step",
    "done",
  ]);
  const result = JSON.parse(got.events[4]?.data ?? "{}");
  expect(result).toEqual({
    callId: "c1",
    tool: "list_events",
    status: "ok",
    output: "1 event: Meetup.",
    raw: [{ id: "ev1", title: "Meetup" }],
  });
  expect(h.agentDb.getJob(job)).toMatchObject({ payerDid: city, ownerDid: city, askerDid: alice });
});

test("a write waits for approval across a host restart and runs exactly once after approval", async () => {
  const root = tempRoot();
  const { completer, seen } = scripted([() => callTool("w1", "post_note", { text: "Meetup moved to 7pm" }), () => say("Posted the note.")]);
  const { bridge, writes } = writeBridge();
  const before = mount({ root, completer, bridge });
  const { job } = await before.client(alice).call("start", { scope: "city", ask: "Tell everyone the meetup moved to 7pm" });
  await vi.waitFor(async () => expect((await before.client(alice).call("get", { job })).state).toBe("waiting_approval"));
  const paused = await before.client(alice).call("get", { job });
  expect(paused.pending).toEqual({ callId: "w1", tool: "post_note", input: '{"text":"Meetup moved to 7pm"}' });
  expect(kinds(paused.events)).toEqual(["user", "assistant", "tool_call", "step", "approval_req"]);
  expect(writes).toEqual([]);
  before.unmount();

  const after = mount({ root, completer, bridge });
  expect((await after.client(alice).call("get", { job })).state).toBe("waiting_approval");
  expect(
    await after
      .client(carol)
      .call("get", { job })
      .catch((err) => err.word),
  ).toBe("deny");
  await expect(after.client(alice).call("approve", { job, callId: "nope", allow: true })).rejects.toMatchObject({ word: "conflict" });
  expect(await after.client(alice).call("approve", { job, callId: "w1", allow: true })).toMatchObject({ job });
  await vi.waitFor(async () => expect((await after.client(alice).call("get", { job })).state).toBe("done"));
  await after.engine.idle();
  expect(writes).toEqual([{ key: `${job}:w1`, by: alice }]);
  expect(seen).toHaveLength(2);
  const got = await after.client(alice).call("get", { job });
  expect(got.trace?.toolCalls).toBe(1);
  expect(kinds(got.events).slice(4)).toEqual(["approval_req", "approval_res", "tool_result", "assistant", "step", "done"]);
  expect(JSON.parse(got.events[6]?.data ?? "{}")).toMatchObject({
    status: "ok",
    output: "Posted note-1.",
    raw: { posted: true, id: "note-1" },
  });
  expect(after.agentDb.listInflightWrites()).toEqual([]);
});

test("a host crash during an executing write leaves the job needing a check and never replays the write", async () => {
  const root = tempRoot();
  const { completer, seen } = scripted([
    () => callTool("w1", "post_note", { text: "Publish the recap" }),
    () => say("Done after the check."),
  ]);
  const hang = new Promise<void>(() => {});
  const { bridge, writes } = writeBridge(() => hang);
  const before = mount({ root, completer, bridge });
  const { job } = await before.client(alice).call("start", { scope: "city", ask: "Publish the recap" });
  await vi.waitFor(async () => expect((await before.client(alice).call("get", { job })).state).toBe("waiting_approval"));
  await before.client(alice).call("approve", { job, callId: "w1", allow: true });
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  expect(before.agentDb.listInflightWrites()).toMatchObject([{ jobId: job, callId: "w1", phase: "executing" }]);
  before.unmount();

  const after = mount({ root, completer, bridge: writeBridge().bridge });
  await vi.waitFor(async () => expect((await after.client(alice).call("get", { job })).state).toBe("needs_reconcile"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const got = await after.client(alice).call("get", { job });
  expect(got.reconcile).toEqual({ callId: "w1", tool: "post_note", idempotencyKey: `${job}:w1` });
  expect(got.pending).toBeUndefined();
  expect(writes).toHaveLength(1);
  expect(seen).toHaveLength(1);

  await after.client(alice).call("approve", { job, callId: "w1", allow: true });
  await vi.waitFor(async () => expect((await after.client(alice).call("get", { job })).state).toBe("done"));
  await after.engine.idle();
  expect(writes).toHaveLength(1);
  const final = await after.client(alice).call("get", { job });
  expect(final.reconcile).toBeUndefined();
  expect(JSON.parse(final.events.find((ev) => ev.kind === "tool_result")?.data ?? "{}")).toMatchObject({ status: "reconciled" });
});

test("a 429 from the first provider falls back and the ledger records each paid attempt for the job", async () => {
  const root = tempRoot();
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  onTestFinished(() => quota.ledger.close());
  const ledger = quota.ai;
  if (!ledger) throw new Error("missing ledger");
  ledger.configure({ key: carol, amount: 10_000_000, by: city, revision: 0 });
  const models: string[] = [];
  const hub = new CityServiceHub({
    root,
    city,
    env: { DEEPSEEK_API_KEY: "stub", OPENROUTER_API_KEY: "stub" },
    fetcher: async (_url, init) => {
      const body = asObject(JSON.parse(String(init?.body)));
      models.push(String(body?.model));
      if (models.length === 1) return Response.json({ error: { message: "Busy" } }, { status: 429 });
      return Response.json({
        id: "fallback-1",
        choices: [{ message: { role: "assistant", content: "Answered by the fallback." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 101, completion_tokens: 12, cost: 0.000022 },
      });
    },
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [{ provider: "openrouter", model: "openai/gpt-4.1-mini", zdr: true }],
    },
  });
  const { completer, seen } = scripted([]);
  const h = mount({ root, completer, hub, quota });
  const { job } = await h.client(carol).call("start", { scope: "self", ask: "What is on this week?" });
  await vi.waitFor(async () => expect((await h.client(carol).call("get", { job })).state).toBe("done"));
  await h.engine.idle();

  expect(seen).toHaveLength(0);
  expect(models).toEqual(["deepseek-flash", "openai/gpt-4.1-mini"]);
  const rows = ledger.history(carol).items;
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.task === job && row.step === "step-1")).toBe(true);
  const paid = rows.reduce((sum, row) => sum + (row.cost ?? 0), 0);
  expect(paid).toBe(22);
  const got = await h.client(carol).call("get", { job });
  expect(got).toMatchObject({ state: "done", text: "Answered by the fallback.", trace: { costMicros: 22 } });
  expect(JSON.parse(got.events.find((ev) => ev.kind === "step")?.data ?? "{}")).toMatchObject({ costMicros: 22 });
  expect(ledger.reports().taskTotal(carol, job)).toMatchObject({ attempts: 2, spent: 22 });
});

test("only coordinators start the city assistant and replays of one start id return the same job", async () => {
  const { completer } = scripted([() => say("ok"), () => say("ok")]);
  const h = mount({ root: tempRoot(), completer });
  await expect(h.client(carol).call("start", { scope: "city", ask: "x" })).rejects.toMatchObject({ word: "deny" });
  const first = await h.client(alice).call("start", { scope: "city", ask: "x", id: "req-1" });
  const again = await h.client(alice).call("start", { scope: "city", ask: "x", id: "req-1" });
  expect(again.job).toBe(first.job);
  await h.engine.idle();
  expect(
    await h
      .client(carol)
      .call("stop", { job: first.job })
      .catch((err) => err.word),
  ).toBe("deny");
});
