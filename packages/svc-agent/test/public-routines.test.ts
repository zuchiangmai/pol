import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const host = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const guest = "did:zu:dddddddddddddddddddddddd";

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "pol-public-routine-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const config = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  const prompts: string[] = [];
  const { runner, routines } = agentProvider({
    city,
    storage,
    store,
    config,
    meter,
    tools: new ToolRegistry(),
    keys: new KeyState("mock"),
    getSandbox: () => undefined,
    is: (did) => did === owner,
    completer: {
      provider: "Mock",
      model: "test",
      async chat(req) {
        prompts.push(req.messages.findLast((m) => m.role === "user")?.content ?? "");
        return { text: "Handled.", model: "test", tokens: 5, cut: false };
      },
    },
  });
  onTestFinished(async () => {
    routines.dispose();
    runner.dispose();
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = storage.now();
  let at = now - 1000;
  const signer = secretKeySigner(randomSecretKey());
  const put = async (by: string, type: string, key: string, body: ValueMap, prev: ReturnType<typeof recordCid>[] = [], complete = true) => {
    const cid = bodyCid(body);
    const header = await signRecord({ by, to: city, type, key, at: ++at, prev, body: cid }, signer);
    const record = recordCid(header);
    const supply = () => storage.catalog.putBody(by, cid, encode(body));
    storage.write(() => {
      storage.catalog.add(record, encode(header), header, false);
      if (complete) supply();
    }, at);
    return { record, complete: () => storage.write(supply, at) };
  };
  const membership = { who: host, kind: "resident", ok: true };
  const request = await put(host, "city/role", "join", membership);
  await put(city, "city/role", "member", membership, [request.record]);
  const event = (title: string, extra: ValueMap = {}) => ({
    title,
    place: "Hall",
    about: "Details",
    start: now + 100,
    end: now + 200,
    checkinCode: "private-token",
    ...extra,
  });
  const save = (plugins: string[], id?: string) =>
    routines.save(owner, {
      ...(id ? { id } : {}),
      bot: "demo",
      name: "Calendar",
      prompt: "Review public updates.",
      eventType: "ev/event",
      plugins,
    });
  return { put, event, save, routines, prompts, store, runner };
}

test("disposing during Pi inspection cannot cancel the city's sleeping editorial task", async () => {
  const { runner, routines, store } = await setup();
  const harness = runner.ensureHarness();
  const failed = vi.fn();
  await routines.start(failed);
  const abort = vi.spyOn(harness, "abortTask");
  const inspect = harness.inspect.bind(harness);
  const closed = vi.fn();
  vi.spyOn(harness, "inspect").mockImplementationOnce(async (...args) => {
    const snapshot = await inspect(...args);
    routines.dispose();
    closed();
    return snapshot;
  });
  routines.save(owner, {
    bot: "demo",
    name: "Paused",
    prompt: "Review updates.",
    schedule: "daily:08:00",
    timezone: "UTC",
    enabled: false,
  });
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  await store.persist();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(abort).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
});

test("event routines send only the public calendar projection, including on a manual run", async () => {
  const { put, event, save, routines, prompts, runner } = await setup();
  await put(host, "ev/event", "old", event("Old talk"));
  const routine = save(["events"]);
  await put(host, "ev/event", "link", event("Hidden talk", { scope: "link" }));
  await put(host, "ev/event", "polis", event("Members only", { scope: "polis" }));
  await put(host, "ev/event", "cancelled", event("Cancelled talk", { state: "cancelled" }));
  await put(guest, "ev/event", "pending", event("Pending talk"));
  await put(host, "ev/event", "talk", event("Public talk"));
  expect(await routines.tick()).toMatchObject([{ triggered: true }]);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("Public talk");
  expect(prompts[0]).toContain("/events/");
  expect(prompts[0]).not.toMatch(/Old talk|Hidden talk|Members only|Cancelled talk|Pending talk|private-token/);
  expect(await routines.tick()).toMatchObject([{ triggered: false }]);
  await put(host, "ev/event", "second", event("Next talk"));
  const run = await routines.runNow(owner, routine.id);
  expect(run.job).toBeDefined();
  await runner.drain();
  expect(prompts.at(-1)).toContain("Next talk");
  expect(prompts.at(-1)).not.toContain("private-token");
});

test("an event routine without Events access cannot consume the cursor or run manually", async () => {
  const { put, event, save, routines, prompts, store } = await setup();
  const routine = save([]);
  await put(host, "ev/event", "talk", event("Public talk"));
  expect(await routines.tick()).toMatchObject([{ triggered: false }]);
  await expect(routines.runNow(owner, routine.id)).rejects.toMatchObject({ word: "deny" });
  expect(store.getRoutine(city, routine.id)?.lastCursor).toBe(routine.lastCursor);
  expect(prompts).toHaveLength(0);
  save(["events"], routine.id);
  expect(await routines.tick()).toMatchObject([{ triggered: true }]);
  expect(prompts).toHaveLength(1);
});

test("an incomplete calendar delays the full event batch without blocking notices", async () => {
  const { put, event, save, routines, prompts, store } = await setup();
  const routine = save(["events"]);
  routines.save(owner, { bot: "notices", name: "Notices", prompt: "Show these.", eventType: "bulletin/notice" });
  const pending = await put(host, "ev/event", "partial", event("First talk"), [], false);
  await put(host, "ev/event", "newer", event("Second talk"));
  await put(host, "notice/post", "notice", { title: "New notice" });
  await routines.tick();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("New notice");
  expect(store.getRoutine(city, routine.id)?.lastCursor).toBe(routine.lastCursor);
  await expect(routines.runNow(owner, routine.id)).rejects.toMatchObject({ word: "busy" });
  pending.complete();
  await routines.tick();
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("First talk");
  expect(prompts[1]).toContain("Second talk");
  expect(prompts[1]).not.toContain("private-token");
});
