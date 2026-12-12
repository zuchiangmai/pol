import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Patch } from "@pol/boot";
import { profiles } from "@pol/profiles";
import { AgentStore, ManuscriptWriterScheduler } from "@pol/svc-agent";
import { afterEach, expect, test, vi } from "vitest";

let dir: string;
let host: App | undefined;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function start(patches: Patch[]): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "pol-quota-host-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory: `http://127.0.0.1:${dirPort}`, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
        ...patches,
      ],
    },
  ]);
  return host.ctx.get("cities")?.city() as string;
}

afterEach(async () => {
  await host?.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
  delete process.env.POL_TEST_AI_KEY;
});

const keys = () =>
  host?.ctx
    .get("quota")
    ?.city.list()
    .map((m) => m.key);

test("the services that are on register their meters; a row turned off takes its meter away, a row turned on brings it", async () => {
  process.env.POL_TEST_AI_KEY = "sk-test-not-real";
  await start([
    { op: "disabled", id: "ai", disabled: false },
    { op: "config", id: "ai", config: { keyEnv: "POL_TEST_AI_KEY", probeMs: 0 } },
  ]);
  expect(keys()).toEqual(["ai.tokens", "garden.records"]);
  const ai = host?.ctx
    .get("quota")
    ?.city.overview()
    .meters.find((m) => m.key === "ai.tokens");
  expect(ai).toMatchObject({ unit: "tokens", window: "day", perPerson: 500_000, perCity: 3_000_000, monthMicros: 0 });
  await host?.loader.update("ai", { disabled: true });
  expect(keys()).toEqual(["garden.records"]);
  await host?.loader.update("ai", { disabled: false });
  expect(keys()).toEqual(["ai.tokens", "garden.records"]);
});

test("a plugin that registers a meter is all it takes to be listed, and its counts are the ledger's", async () => {
  const city = await start([]);
  const quota = host?.ctx.get("quota");
  const fiber = host?.ctx.use({
    name: "probe",
    inject: ["quota"],
    apply(ctx) {
      const meter = ctx.quota.meter({ service: "probe", id: "calls", label: "Probe calls", unit: "calls", window: "day", perPerson: 3 });
      meter.take(city, 2);
    },
  });
  await fiber;
  expect(keys()).toContain("probe.calls");
  expect(quota?.city.overview().meters.find((m) => m.key === "probe.calls")).toMatchObject({ cityUsed: 2, perPerson: 3 });
  await fiber?.dispose();
  expect(keys()).not.toContain("probe.calls");
});

const payer = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const fakeBase = "https://fixture.invalid";
const config = { base: fakeBase, keyEnv: "POL_TEST_AI_KEY", who: "anyone", probeMs: 0 };
const assistant = { ...config, exeTokenEnv: "POL_TEST_MISSING_EXE", ironProxyTokensEnv: "POL_TEST_MISSING_PROXY" };

async function toggle(app: App, id: string, on: boolean) {
  await app.loader.update(id, { disabled: !on });
  await app.loader.await();
}

function account(app: App) {
  const ai = app.ctx.get("quota")?.city.ai;
  if (!ai) throw new Error("Expected a billing ledger");
  return ai;
}

test("retiring the quota row prevents stale access and keeps every hold and pending receipt for the next installation", async () => {
  await start([]);
  if (!host) throw new Error("No test host");
  const retired = host.ctx.get("quota");
  if (!retired) throw new Error("No test quota");
  const ai = account(host);
  ai.configure({ by: payer, key: payer, revision: 0, amount: 1_000_000 });
  for (const id of ["waiting", "sent", "paid"])
    ai.reserve({ id, service: "agent", purpose: "chat", provider: "fixture", payer, ceiling: 200_000 });
  ai.pending("waiting", { cost: 12_345, source: "catalog", provisional: true, receipt: "test-receipt" });
  ai.settle("paid", { cost: 140_000, source: "provider" });
  await toggle(host, "quota", false);
  expect(host.ctx.get("quota")).toBeUndefined();
  expect(() => retired.city).toThrow();
  await toggle(host, "quota", true);
  const fresh = account(host);
  expect(fresh).not.toBe(ai);
  expect(fresh.balance(payer)).toMatchObject({ spent: 140_000, pending: 200_000, held: 200_000, available: 460_000 });
  expect(fresh.unresolved()).toMatchObject([{ id: "waiting", receipt: "test-receipt", estimatedCost: 12_345 }]);
  expect(fresh.recover(Date.now() + 16 * 60_000)).toBe(1);
  expect(fresh.recover(Date.now() + 16 * 60_000)).toBe(0);
  expect(fresh.balance(payer)).toMatchObject({ spent: 140_000, pending: 400_000, held: 0, available: 460_000 });
  fresh.settle("sent", { cost: 100_000, source: "provider" });
  fresh.settle("sent", { cost: 100_000, source: "provider" });
  expect(fresh.balance(payer)).toMatchObject({ spent: 240_000, pending: 200_000, held: 0, available: 560_000 });
});

test("twenty real loader cycles leave one writer, one agent and no idle paid requests, including independent AI and absent quota", async () => {
  process.env.POL_TEST_AI_KEY = "fixture";
  const city = await start([
    { op: "config", id: "ai", config },
    { op: "config", id: "agent", config: assistant },
  ]);
  if (!host) throw new Error("No test host");
  const app = host;
  const svc = app.ctx.get("svc")?.services;
  const names = () =>
    svc
      ?.of(city)
      .map((p) => p.description.name)
      .sort();
  const started = vi.spyOn(ManuscriptWriterScheduler.prototype, "startTimer");
  const triggered = vi.spyOn(ManuscriptWriterScheduler.prototype, "trigger");
  const closed = vi.spyOn(AgentStore.prototype, "close");
  const calls = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", calls);
  await toggle(app, "quota", false);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const baseline = vi.getTimerCount();
  await toggle(app, "ai", true);
  await toggle(app, "agent", true);
  expect(names()).toEqual([]);
  for (let cycle = 0; cycle < 20; cycle++) {
    await toggle(app, "quota", true);
    expect(names()).toEqual(["agent", "ai", "quota"]);
    expect(keys()).toEqual(["agent.tokens", "ai.tokens", "garden.records"]);
    expect(app.ctx.get("agent")).toBeDefined();
    expect(started).toHaveBeenCalledTimes(cycle + 1);
    const writer = started.mock.contexts.at(-1);
    if (!(writer instanceof ManuscriptWriterScheduler)) throw new Error("Writer was not started");
    await toggle(app, "ai", false);
    expect(names()).toEqual(["agent", "quota"]);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(triggered).toHaveBeenCalledTimes(cycle + 1);
    writer.notify("arc/deck");
    await toggle(app, "ai", true);
    if (cycle % 2 === 0) {
      writer.dispose();
      await vi.advanceTimersByTimeAsync(65_000);
      expect(triggered).toHaveBeenCalledTimes(cycle + 1);
      await toggle(app, "agent", false);
      expect(names()).toEqual(["ai", "quota"]);
      expect(keys()).toEqual(["ai.tokens", "garden.records"]);
    }
    await toggle(app, "quota", false);
    expect(names()).toEqual([]);
    expect(closed).toHaveBeenCalledTimes(cycle + 1);
    expect(app.ctx.get("agent")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(triggered).toHaveBeenCalledTimes(cycle + 1);
    await toggle(app, "agent", true);
    expect(vi.getTimerCount()).toBe(baseline);
  }
  expect(calls).not.toHaveBeenCalled();
}, 20_000);

const prompt = { messages: [{ role: "user", content: "A local lifecycle check." }], max: 16 };
const answer = (id: string) =>
  Response.json({
    id,
    choices: [{ message: { content: "ready" }, finish_reason: "stop" }],
    usage: { cost: 0.00007, cost_usd: 0.00007, prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
  });

test("a removed AI provider cannot initiate another paid request and its replacement bills once without the agent", async () => {
  process.env.POL_TEST_AI_KEY = "fixture";
  const city = await start([{ op: "config", id: "ai", config }]);
  if (!host) throw new Error("No test host");
  let count = 0;
  const calls = vi.fn(async () => answer(`receipt-${++count}`));
  vi.stubGlobal("fetch", calls);
  await toggle(host, "ai", true);
  const services = host.ctx.get("svc")?.services;
  const old = services?.get(city, "ai");
  if (!old) throw new Error("Missing AI service");
  const ai = account(host);
  const set = (amount: number) => ai.configure({ key: payer, by: city, amount, revision: ai.revision() });
  set(0);
  await expect(old.call("chat", prompt, { to: city, asker: payer })).rejects.toMatchObject({ word: "full" });
  expect(calls).not.toHaveBeenCalled();
  set(1_000_000);
  await toggle(host, "ai", false);
  expect(services?.get(city, "ai")).toBeUndefined();
  await expect(old.call("chat", prompt, { to: city, asker: payer })).rejects.toMatchObject({ word: "none" });
  expect(calls).not.toHaveBeenCalled();
  await toggle(host, "ai", true);
  await expect(services?.get(city, "ai")?.call("chat", prompt, { to: city, asker: payer })).resolves.toMatchObject({ text: "ready" });
  expect(calls).toHaveBeenCalledTimes(1);
  expect(ai.balance(payer)).toMatchObject({ spent: 70, pending: 0, held: 0 });
  expect(host.ctx.get("quota")?.city.overview().monthMicros).toBe(70);
});

test("a request sent before metering was detached retains its full reservation, even when its late response can no longer be recorded", async () => {
  process.env.POL_TEST_AI_KEY = "fixture";
  const city = await start([{ op: "config", id: "ai", config }]);
  if (!host) throw new Error("No test host");
  let reply!: (response: Response) => void;
  let dispatch!: () => void;
  const sent = new Promise<void>((resolve) => {
    dispatch = resolve;
  });
  const calls = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        reply = resolve;
        dispatch();
      }),
  );
  vi.stubGlobal("fetch", calls);
  await toggle(host, "ai", true);
  const svc = host.ctx.get("svc")?.services;
  const provider = svc?.get(city, "ai");
  if (!provider) throw new Error("Missing AI service");
  const ai = account(host);
  ai.configure({ key: payer, by: city, amount: 1_000_000, revision: 0 });
  const inFlight = provider.call("chat", prompt, { to: city, asker: payer });
  await Promise.race([sent, inFlight]);
  const held = ai.balance(payer).held;
  expect(held).toBeGreaterThan(0);
  await toggle(host, "quota", false);
  expect(svc?.get(city, "ai")).toBeUndefined();
  reply(answer("late"));
  await expect(inFlight).rejects.toMatchObject({ word: "busy" });
  await toggle(host, "quota", true);
  const reopened = account(host);
  expect(reopened.balance(payer)).toMatchObject({ spent: 0, held, pending: 0 });
  expect(reopened.recover(Date.now() + 16 * 60_000)).toBe(1);
  expect(reopened.balance(payer)).toMatchObject({ spent: 0, held: 0, pending: held });
  expect(reopened.unresolved()).toHaveLength(1);
  expect(calls).toHaveBeenCalledTimes(1);
});
