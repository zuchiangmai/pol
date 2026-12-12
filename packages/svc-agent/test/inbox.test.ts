import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import type { AgentChatAnswer } from "../src/loop.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const other = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const home = { bot: "content", continueBot: true };
const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "pol-agent-inbox-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function mount(
  root: string,
  chat: (prompt: string) => Partial<AgentChatAnswer> | Promise<Partial<AgentChatAnswer>> = () => ({}),
  isCoordinator = () => true,
  isResident = () => true,
) {
  const storage = new Storage(root);
  const store = new AgentStore(agentDbPath(root));
  const vm = createPiVm(join(root, "vm"));
  const sandbox = vm.sandbox();
  const config = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(config));
  const prompts: string[] = [];
  const { provider, runner, gate } = agentProvider({
    city,
    config,
    store,
    storage,
    meter,
    checkpoints: new LocalDiskCheckpointStore(root),
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "inbox-v1",
      async chat(req) {
        const prompt = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
        prompts.push(prompt);
        return { model: "inbox-v1", tokens: 10, cut: false, text: `Done ${prompt}`, ...(await chat(prompt)) };
      },
    },
    is: (_did, who) => (who === "coordinator" ? isCoordinator() : isResident()),
  });
  vm.attach(gate);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    runner.dispose();
    store.close();
    storage.close();
  }
  cleanup.push(close);
  return { provider, runner, store, meter, prompts, close };
}

test("A, A, B, B on one bot executes only A and B, including after remount", async () => {
  const root = workspace();
  const h = mount(root);
  const ids = new Set<string>();
  for (const id of ["A", "A", "B", "B"]) {
    const started = await h.provider.call("start", { ...home, id, ask: id }, { asker, to: city });
    ids.add(String(started.job));
    await h.runner.drain();
  }
  expect(h.prompts).toEqual(["A", "B"]);
  expect(ids.size).toBe(1);
  h.close();
  const again = mount(root);
  again.meter.add(asker, again.meter.limit(asker));
  const replay = again.runner.start(asker, { ...home, id: "B", ask: "B" });
  await again.runner.drain();
  expect(again.prompts).toEqual([]);
  expect(ids.has(replay.job)).toBe(true);
  expect(again.store.eventsAfter(replay.job, 0).filter((e) => e.kind === "user")).toHaveLength(2);
});

test("a replay requires current authorization, no fresh quota and an identical request", async () => {
  let authorized = true;
  const h = mount(workspace(), undefined, () => authorized);
  const request = { ...home, id: "once", ask: "A", owner: city };
  const { job } = h.runner.start(asker, request);
  await h.runner.drain();
  h.meter.add(city, h.meter.limit(city));
  h.meter.add(asker, h.meter.limit(asker));
  expect(h.runner.start(asker, request)).toMatchObject({ job, state: "done" });
  expect(() => h.runner.start(asker, { ...request, ask: "different" })).toThrow(/conflict/i);
  authorized = false;
  expect(() => h.runner.start(asker, request)).toThrow(/coordinators/);
  expect(() => h.runner.start(asker, { ...home, id: "once", ask: "A" })).toThrow();
  expect(h.prompts).toEqual(["A"]);
});

test("city bot continuations retain their authenticated payer and isolate caller workspaces", async () => {
  const h = mount(workspace());
  const request = { ...home, id: "once", ask: "A", owner: city };
  const a = h.runner.start(asker, request);
  await h.runner.drain();
  const b = h.runner.start(other, { ...request, ask: "other workspace" });
  await h.runner.drain();
  expect(a.job).not.toBe(b.job);
  const status = await h.provider.call("bots-status", { owner: city }, { asker, to: city });
  expect(status.bots).toMatchObject([{ bot: home.bot, job: a.job, lastSummary: "Done A" }]);
  const next = h.runner.start(asker, { ...request, id: "second" });
  await h.runner.drain();
  expect(next.job).toBe(a.job);
  expect(h.store.getJob(next.job)).toMatchObject({ payer: asker, owner: city });
  expect(h.store.getJob(b.job)).toMatchObject({ payer: other, owner: city });
  expect(h.prompts).toEqual(["A", "other workspace", "A"]);
  expect([h.meter.used(asker), h.meter.used(other), h.meter.used(city)]).toEqual([20, 10, 0]);
});

test("steering before and during approval survives restart and old say calls keep equal messages", async () => {
  const root = workspace();
  const question = { id: "q", type: "function", function: { name: "ask_owner", arguments: JSON.stringify({ prompt: "Which?" }) } };
  const h = mount(root, () => ({ calls: [question] }));
  const { job } = h.runner.start(asker, { ...home, ask: "A" });
  h.runner.say(asker, job, "before");
  await h.runner.drain();
  expect(h.store.getJob(job)?.state).toBe("waiting_approval");
  h.runner.say(asker, job, "during");
  h.runner.say(asker, job, "during");
  const b = { ...home, id: "B", ask: "extra" };
  h.runner.start(asker, b);
  h.runner.start(asker, b);
  h.close();

  const again = mount(root);
  again.runner.approve(asker, { job, callId: "q", allow: true, input: "blue" });
  await again.runner.drain();
  expect(again.store.getJob(job)?.state).toBe("done");
  const output = again.prompts.join("\n");
  expect(output).toContain("blue");
  expect(output.match(/before|during|extra/g)).toEqual(["before", "during", "during", "extra"]);
  expect(() => again.runner.approve(asker, { job, callId: "q", allow: true })).toThrow();
});

test("two independent runners can replay and steer a single in-flight turn without a second dispatch", async () => {
  const root = workspace();
  const first = mount(root);
  const second = mount(root);
  const a = { ...home, id: "A", ask: "A" };
  const b = { ...home, id: "B", ask: "B" };
  const { job } = first.runner.start(asker, a);
  expect(second.runner.start(asker, a).job).toBe(job);
  expect(second.runner.start(asker, b).job).toBe(job);
  expect(first.runner.start(asker, b).job).toBe(job);
  await Promise.all([first.runner.drain(), second.runner.drain()]);
  expect(first.prompts).toEqual(["A", "B"]);
  expect(second.prompts).toEqual([]);
  expect(second.store.getJob(job)?.state).toBe("done");
});

test("an approval survives a second restart and preserves the original payer", async () => {
  const root = workspace();
  const question = { id: "q", type: "function", function: { name: "ask_owner", arguments: JSON.stringify({ prompt: "Which?" }) } };
  const first = mount(root, () => ({ calls: [question] }));
  const { job } = first.runner.start(asker, { ...home, ask: "Choose", owner: city });
  await first.runner.drain();
  first.close();
  const second = mount(root);
  second.runner.approve(other, { job, callId: "q", allow: true, input: "green" });
  second.close();
  const last = mount(root);
  await last.runner.drain();
  expect(last.prompts).toEqual(["Owner answered your question: green"]);
  expect([last.meter.used(asker), last.meter.used(other), last.meter.used(city)]).toEqual([10, 0, 0]);
  expect(last.store.eventsAfter(job, 0).filter((e) => e.kind === "approval_res")).toHaveLength(1);
});

test("queued recovery rechecks the original requester's current access before contacting Pi", async () => {
  const root = workspace();
  const first = mount(root);
  const { job } = first.runner.start(asker, { ...home, ask: "Do not dispatch after revocation" });
  first.close();
  const again = mount(
    root,
    undefined,
    () => false,
    () => false,
  );
  await again.runner.drain();
  expect(again.prompts).toEqual([]);
  expect(again.store.getJob(job)?.state).toBe("failed");
});

test("accepted but unclaimed requests resume after a restart", async () => {
  const root = workspace();
  const h = mount(root);
  const { job } = h.runner.start(asker, { ...home, id: "A", ask: "accepted" });
  h.close();
  const again = mount(root);
  await again.runner.drain();
  expect(again.store.getJob(job)?.state).toBe("done");
  expect(again.prompts).toEqual(["accepted"]);
});

test("stop revokes pending inputs, retains their receipts and never resurrects a cancelled turn", async () => {
  const root = workspace();
  const h = mount(root);
  const { job } = h.runner.start(asker, { ...home, id: "A", ask: "initial" });
  const next = { ...home, id: "B", ask: "cancel this too" };
  h.runner.start(asker, next);
  h.runner.stop(asker, job);
  await h.runner.drain();
  h.close();
  const again = mount(root);
  expect(again.runner.start(asker, next)).toMatchObject({ job, state: "stopped" });
  again.runner.say(asker, job, "fresh");
  await again.runner.drain();
  expect(again.prompts).toEqual(["fresh"]);
});

test("a second SQLite connection respects live leases and fences late events after takeover", () => {
  const path = agentDbPath(workspace());
  const first = new AgentStore(path);
  const second = new AgentStore(path);
  cleanup.push(
    () => first.close(),
    () => second.close(),
  );
  const { job } = first.createJob({ city, asker, ask: "A", slot: "main", think: false, messages: [], now: 100 });
  const lease = first.inbox.claim(job.id, 101, () => 102);
  expect(lease).toBeDefined();
  if (!lease) return;
  expect(first.inbox.isCurrent(lease)).toBe(true);
  expect(second.recoverRunning(city, 102)).toEqual([]);
  expect(second.inbox.claim(job.id, 103)).toBeUndefined();
  const afterExpiry = 1_000_000;
  expect(second.recoverRunning(city, afterExpiry)).toEqual([job.id]);
  const newer = second.inbox.claim(job.id, afterExpiry);
  expect(newer?.generation).toBeGreaterThan(lease.generation);
  expect(() => first.inbox.withRun(lease, () => first.updateJob(job.id, { state: "done", updatedAt: afterExpiry }))).toThrow(/expired/);
  expect(() => first.inbox.withRun(lease, () => first.appendEvent(job.id, "done", {}, afterExpiry))).toThrow(/expired/);
  expect(second.getJob(job.id)?.state).toBe("running");
  expect(second.eventsAfter(job.id, 0).some((event) => event.kind === "done")).toBe(false);
});

test("reviewing an interrupted dispatch keeps later steering for an explicit continuation", async () => {
  const root = workspace();
  const first = mount(root);
  const { job } = first.runner.start(asker, { ...home, ask: "Original outbound" });
  const lease = first.store.inbox.claim(job, 101);
  if (!lease) throw new Error("No lease");
  first.store.inbox.dispatch(lease, 102);
  first.runner.say(asker, job, "Include the extra note");
  first.close();
  const again = mount(root);
  expect(again.store.getJob(job)?.state).toBe("stopped");
  expect(again.prompts).toEqual([]);
  again.runner.say(asker, job, "I checked the previous operation");
  await again.runner.drain();
  expect(again.prompts).toHaveLength(1);
  expect(again.prompts[0]).toContain("Include the extra note");
  expect(again.prompts[0]).not.toContain("Original outbound");
});

test("uncertain outbound work is held for review after lease expiry, never automatically sent twice", () => {
  const store = new AgentStore(agentDbPath(workspace()));
  cleanup.push(() => store.close());
  const { job } = store.createJob({ city, asker, ask: "A", slot: "main", think: false, messages: [], now: 100 });
  const lease = store.inbox.claim(job.id, 101);
  if (!lease) throw new Error("No lease");
  store.inbox.dispatch(lease, 102);
  expect(store.recoverRunning(city, 1_000_000)).toEqual([job.id]);
  expect(store.getJob(job.id)).toMatchObject({ state: "stopped", stopReason: expect.stringMatching(/review/) });
  expect(store.inbox.claim(job.id, 1_000_001)).toBeUndefined();
});
