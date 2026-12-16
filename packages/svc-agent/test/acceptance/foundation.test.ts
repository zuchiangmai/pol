import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { description } from "@pol/contract/svc/agent";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import type { ServiceClient, ValueMap } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../src/agent-db.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const alice = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const bob = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const carol = "did:zu:dddddddddddddddddddddddd";
const coordinators = new Set([alice, bob]);

function harness() {
  const root = mkdtempSync(join(tmpdir(), "pol-foundation-"));
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root));
  const config = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  const { provider, runner } = agentProvider({
    city,
    store,
    agentDb,
    config,
    meter,
    tools: new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000 })),
    keys: new KeyState("mock-foundation"),
    is: (did, who) => (who === "coordinator" ? coordinators.has(String(did)) : did === alice || did === bob || did === carol),
    getSandbox: () => undefined,
    completer: { provider: "Mock", model: "mock", chat: async () => ({ text: "ok", model: "mock", tokens: 1, cut: false }) },
  });
  onTestFinished(() => {
    runner.dispose();
    agentDb.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const client = (asker: string) =>
    ({ call: (call: string, input: ValueMap) => provider.call(call, input, { asker, to: city }) }) as unknown as ServiceClient<
      typeof description
    >;
  return { agentDb, client };
}

const word = async (call: Promise<unknown>) => {
  try {
    await call;
    return "ok";
  } catch (err) {
    return (err as { readonly word?: string }).word ?? String(err);
  }
};

test("two coordinators see one shared item; the first claim wins and the second is told it conflicts", async () => {
  const h = harness();
  const { item } = h.agentDb.ensureWorkItem({
    city,
    ownerDid: city,
    kind: "event_recap",
    dedupeKey: "event_recap:ev1",
    title: "Recap the Chiang Mai meetup",
    aboutJson: JSON.stringify({ event: `${city}~ev1` }),
    sourceHash: "h1",
  });

  const seenByAlice = await h.client(alice).call("item-list", { scope: "city" });
  const seenByBob = await h.client(bob).call("item-list", { scope: "city", states: ["new"] });
  expect(seenByAlice).toEqual(seenByBob);
  expect(seenByAlice.items).toEqual([
    expect.objectContaining({ id: item.id, scope: "city", kind: "event_recap", state: "new", version: 1, outputs: "[]" }),
  ]);

  const [first, second] = await Promise.allSettled([
    h.client(alice).call("item-action", { id: item.id, action: "claim", expectedVersion: 1 }),
    h.client(bob).call("item-action", { id: item.id, action: "claim", expectedVersion: 1 }),
  ]);
  expect(first).toMatchObject({ status: "fulfilled", value: { item: { state: "doing", assignee: alice, version: 2 } } });
  expect(second).toMatchObject({ status: "rejected", reason: { word: "conflict" } });
  expect((await h.client(bob).call("item-list", { scope: "city" })).items[0]).toMatchObject({ assignee: alice, version: 2 });
  expect(await word(h.client(bob).call("item-action", { id: item.id, action: "claim", expectedVersion: 2 }))).toBe("bad");
  expect(await word(h.client(bob).call("item-action", { id: item.id, action: "snooze", expectedVersion: 2 }))).toBe("bad");
  expect(
    await h.client(bob).call("item-action", { id: item.id, action: "snooze", expectedVersion: 2, remindAt: 1_900_000_000_000 }),
  ).toMatchObject({ item: { state: "snoozed", remindAt: 1_900_000_000_000, version: 3 } });
});

test("residents never see or act on the city's shared work, and only see their own", async () => {
  const h = harness();
  const { item } = h.agentDb.ensureWorkItem({
    city,
    ownerDid: city,
    kind: "pending_review",
    dedupeKey: "pending_review:job1",
    title: "Review the draft",
    aboutJson: "{}",
    sourceHash: "h",
  });
  const own = h.agentDb.ensureWorkItem({
    city,
    ownerDid: carol,
    kind: "scheduled_notice",
    dedupeKey: "notice:1",
    title: "Your weekly digest",
    aboutJson: "{}",
    sourceHash: "h",
  }).item;
  expect(await word(h.client(carol).call("item-list", { scope: "city" }))).toBe("deny");
  expect(await word(h.client(carol).call("item-action", { id: item.id, action: "dismiss", expectedVersion: 1 }))).toBe("none");
  expect(await word(h.client(carol).call("memory-search", { scope: "city", query: "清迈" }))).toBe("deny");
  expect((await h.client(carol).call("item-list", { scope: "self" })).items.map((i) => i.id)).toEqual([own.id]);
  expect((await h.client(alice).call("item-list", { scope: "self" })).items).toEqual([]);
  expect(await word(h.client(alice).call("item-action", { id: own.id, action: "dismiss", expectedVersion: 1 }))).toBe("none");
  expect(await h.client(carol).call("item-action", { id: own.id, action: "dismiss", expectedVersion: 1 })).toMatchObject({
    item: { scope: "self", state: "dismissed" },
  });
});

test("memory-search reads the city's cold memory by Chinese and English keywords at no model cost", async () => {
  const h = harness();
  const scope = { slot: "city" as const, city, ownerDid: city };
  const zh = h.agentDb.insertMemory(scope, { kind: "fact", text: "清迈分享会每月第一个周六举办", sourceRef: "job:1" });
  const en = h.agentDb.insertMemory(scope, { kind: "rule", text: "ZuTalk titles stay under 20 words", sourceRef: "job:2" });
  const ids = async (query: string) =>
    (await h.client(bob).call("memory-search", { scope: "city", query })).hits.map((hit) => [hit.id, hit.source]);
  expect(await ids("清迈分享会")).toEqual([[zh.id, "memory"]]);
  expect(await ids("清迈")).toEqual([[zh.id, "memory"]]);
  expect(await ids("ZuTalk")).toEqual([[en.id, "memory"]]);
  expect(await ids("清迈 ZuTalk")).toEqual([]);
});

test("every call refuses inputs outside the contract's closed words and limits before any handler runs", async () => {
  const h = harness();
  const asAlice = h.client(alice);
  const refused = [
    asAlice.call("start", { ask: "x", scope: "everyone" }),
    asAlice.call("start", { ask: "x", ephemeralProfile: "资".repeat(2001) }),
    asAlice.call("say", { job: "job_1", text: "x", mode: "interrupt" }),
    asAlice.call("item-list", { scope: "town" }),
    asAlice.call("item-action", { id: "wi_1", action: "steal", expectedVersion: 1 }),
    asAlice.call("memory-search", { scope: "city", query: " " }),
    asAlice.call("memory-save", { bot: "b", text: "x", kind: "secret" }),
    asAlice.call("routine-save", { bot: "b", name: "n", prompt: "p", notifyChannel: "sms" }),
  ];
  expect(await Promise.all(refused.map(word))).toEqual(Array(refused.length).fill("bad"));
  expect(h.agentDb.listWorkItems(city, city, undefined, 10)).toEqual([]);
});
