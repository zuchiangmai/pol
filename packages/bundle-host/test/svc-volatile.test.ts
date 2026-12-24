import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PolLoader } from "@pol/boot";
import { isVolatile } from "@pol/boot/config";
import { Storage, SvcRegistry } from "@pol/host";
import * as svcAgent from "@pol/svc-agent";
import { createPiVm } from "@pol/svc-agent/testing";
import * as svcAi from "@pol/svc-ai";
import * as svcArt from "@pol/svc-art";
import * as svcConfig from "@pol/svc-config";
import * as svcEcho from "@pol/svc-echo";
import * as svcGeo from "@pol/svc-geo";
import { Allowance, cityKeys, KeyState, memoryQuota, type Prober, Running, SvcFailure, type Who, ward, watchKey } from "@pol/svc-kit";
import * as svcLink from "@pol/svc-link";
import * as svcLive from "@pol/svc-live";
import * as svcShot from "@pol/svc-shot";
import * as svcSocial from "@pol/svc-social";
import * as svcSola from "@pol/svc-sola";
import * as svcStt from "@pol/svc-stt";
import * as svcVenue from "@pol/svc-venue";
import * as svcZutalk from "@pol/svc-zutalk";
import { Context, createVolatile, Service, updateVolatile } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const VISITOR = "did:zu:vvvvvvvvvvvvvvvvvvvvvvvv";
const COORD = "did:zu:dddddddddddddddddddddddd";

afterEach(() => {
  vi.useRealTimers();
});

test("all 12 svc-* Config schemas wrap operational knobs in Volatile while keeping structural endpoints and env names plain", () => {
  const ai = svcAi.Config({});
  expect(isVolatile(ai.base)).toBe(false);
  expect(isVolatile(ai.keyEnv)).toBe(false);
  expect([
    isVolatile(ai.model),
    isVolatile(ai.tokensPerDay),
    isVolatile(ai.running),
    isVolatile(ai.timeoutMs),
    isVolatile(ai.probeMs),
  ]).toEqual([true, true, true, true, true]);

  const agent = svcAgent.Config({});
  expect([
    isVolatile(agent.base),
    isVolatile(agent.keyEnv),
    isVolatile(agent.exeBase),
    isVolatile(agent.exeTokenEnv),
    isVolatile(agent.ironProxyUrl),
  ]).toEqual([false, false, false, false, false]);
  expect([
    isVolatile(agent.enabled),
    isVolatile(agent.who),
    isVolatile(agent.maxSteps),
    isVolatile(agent.running),
    isVolatile(agent.sandboxEgress),
  ]).toEqual([true, true, true, true, true]);

  const art = svcArt.Config({});
  expect([isVolatile(art.base), isVolatile(art.keyEnv)]).toEqual([false, false]);
  expect([isVolatile(art.model), isVolatile(art.perDay), isVolatile(art.resolution), isVolatile(art.timeoutMs)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const stt = svcStt.Config({});
  expect([isVolatile(stt.base), isVolatile(stt.keyEnv)]).toEqual([false, false]);
  expect([isVolatile(stt.model), isVolatile(stt.langs), isVolatile(stt.secondsPerDay), isVolatile(stt.waitMs)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const shot = svcShot.Config({});
  expect([isVolatile(shot.browser), isVolatile(shot.sandbox)]).toEqual([false, false]);
  expect([isVolatile(shot.perDay), isVolatile(shot.running), isVolatile(shot.timeoutMs), isVolatile(shot.format)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const live = svcLive.Config({});
  expect([isVolatile(live.sayPerMinute), isVolatile(live.likePerMinute), isVolatile(live.issuePerMinute)]).toEqual([true, true, true]);

  const geo = svcGeo.Config({});
  expect(isVolatile(geo.base)).toBe(false);
  expect([isVolatile(geo.who), isVolatile(geo.perMinute), isVolatile(geo.timeoutMs), isVolatile(geo.cacheMs)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const link = svcLink.Config({});
  expect([isVolatile(link.who), isVolatile(link.perMinute), isVolatile(link.running), isVolatile(link.timeoutMs)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const cfg = svcConfig.Config({});
  expect([isVolatile(cfg.always), isVolatile(cfg.probeMs)]).toEqual([false, true]);

  const echo = svcEcho.Config({});
  expect([isVolatile(echo.aiBase), isVolatile(echo.aiKeyEnv)]).toEqual([false, false]);
  expect([isVolatile(echo.who), isVolatile(echo.timeoutMs), isVolatile(echo.perEvent), isVolatile(echo.aiModel)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const sola = svcSola.Config({});
  expect([isVolatile(sola.base), isVolatile(sola.web), isVolatile(sola.auto)]).toEqual([false, false, false]);
  expect([isVolatile(sola.who), isVolatile(sola.timeoutMs), isVolatile(sola.pullMs), isVolatile(sola.maxNew)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const social = svcSocial.Config({});
  expect([isVolatile(social.bskyPds), isVolatile(social.xClientIdEnv)]).toEqual([false, false]);
  expect([isVolatile(social.who), isVolatile(social.cityWho), isVolatile(social.tickMs), isVolatile(social.perDay)]).toEqual([
    true,
    true,
    true,
    true,
  ]);

  const zutalk = svcZutalk.Config({});
  expect([isVolatile(zutalk.server), isVolatile(zutalk.sonioxBase), isVolatile(zutalk.aiKeyEnv)]).toEqual([false, false, false]);
  expect([
    isVolatile(zutalk.retryMs),
    isVolatile(zutalk.timeoutMs),
    isVolatile(zutalk.residentMonthlyMicros),
    isVolatile(zutalk.aiMicrosPerKChars),
    isVolatile(zutalk.titleMicros),
    isVolatile(zutalk.maxAsyncPerUser),
    isVolatile(zutalk.maxAiPerUser),
    isVolatile(zutalk.maxAiRunning),
  ]).toEqual([true, true, true, true, true, true, true, true]);

  const venue = svcVenue.Config({});
  expect([isVolatile(venue.sonioxBase), isVolatile(venue.sonioxKeyEnv)]).toEqual([false, false]);
  expect([
    isVolatile(venue.enabled),
    isVolatile(venue.who),
    isVolatile(venue.langs),
    isVolatile(venue.sonioxModel),
    isVolatile(venue.holdBreakMs),
    isVolatile(venue.photoDebounceMs),
    isVolatile(venue.waitMs),
    isVolatile(venue.pollMs),
    isVolatile(venue.timeoutMs),
  ]).toEqual([true, true, true, true, true, true, true, true, true]);
});

test("svc-kit Running, Allowance, Quota, ward, and watchKey react immediately to Volatile updates", async () => {
  const maxRun = createVolatile(1);
  const running = new Running(maxRun);
  let releaseFirst!: () => void;
  const firstDone = running.run(ANA, () => new Promise<string>((r) => (releaseFirst = () => r("first"))));
  await expect(running.run(VISITOR, async () => "second")).rejects.toMatchObject({ word: "busy" });

  updateVolatile(maxRun, createVolatile(2));
  await expect(running.run(VISITOR, async () => "second")).resolves.toBe("second");
  releaseFirst();
  await expect(firstDone).resolves.toBe("first");

  const perMin = createVolatile(1);
  const minute = new Allowance(60_000, () => 1_000);
  minute.take([ANA, perMin]);
  expect(() => minute.take([ANA, perMin])).toThrow(SvcFailure);
  updateVolatile(perMin, createVolatile(2));
  expect(() => minute.take([ANA, perMin])).not.toThrow();

  const perPerson = createVolatile(10);
  const perCity = createVolatile(15);
  const cost = createVolatile(2);
  const quota = memoryQuota(() => Date.UTC(2026, 11, 6, 12));
  const { meter } = quota.register({
    service: "ai",
    id: "tokens",
    label: "AI chat",
    unit: "tokens",
    window: "day",
    perPerson,
    perCity,
    costMicrosPerUnit: cost,
  });
  meter.take(ANA, 10);
  expect(() => meter.take(ANA, 1)).toThrow(/allowance/);
  updateVolatile(perPerson, createVolatile(20));
  updateVolatile(cost, createVolatile(5));
  meter.take(ANA, 4);
  expect(quota.overview().meters[0]).toMatchObject({
    perPerson: 20,
    basePerPerson: 20,
    perCity: 15,
    monthMicros: 10 * 2 + 4 * 5,
  });

  const who = createVolatile<Who>("resident");
  const guard = ward((asker, role) => role === "anyone" || asker === ANA, [who]);
  expect(guard.allows(VISITOR)).toBe(false);
  updateVolatile(who, createVolatile<Who>("anyone"));
  expect(guard.allows(VISITOR)).toBe(true);

  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "pol-svc-volatile-probe-"));
  const root = new Context();
  try {
    cityKeys(dir, CITY).write("ai", "sk-live");
    let probes = 0;
    const prober: Prober = {
      provider: "Fake",
      async probe() {
        probes++;
        return {};
      },
    };
    const probeMs = createVolatile(0);
    const fiber = root.use({
      name: "watch-holder",
      apply(ctx: Context) {
        watchKey(ctx, "ai", { keyEnv: "POL_NONE", probeMs, prober, root: dir, city: CITY });
      },
    });
    await fiber;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(probes).toBe(0);

    updateVolatile(probeMs, createVolatile(60_000));
    root.emit("loader/volatile-update", [["probeMs"]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(probes).toBe(1);
    await vi.advanceTimersByTimeAsync(66_000);
    expect(probes).toBe(2);

    updateVolatile(probeMs, createVolatile(0));
    root.emit("loader/volatile-update", [["probeMs"]]);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(probes).toBe(2);
    await fiber.dispose();
  } finally {
    await root.fiber.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PolLoader hot-updates svc-ai config in place without dropping in-flight calls and remounts only when base changes", async () => {
  const roles: Record<string, Who[]> = { [ANA]: ["resident"], [COORD]: ["resident", "coordinator"] };
  const is = (asker: string | undefined, who: Who) => who === "anyone" || (asker !== undefined && (roles[asker] ?? []).includes(who));
  let mounts = 0;
  let disposes = 0;
  let activeProvider: ReturnType<typeof svcAi.aiProvider> | undefined;
  let releaseChat: (() => void) | undefined;
  const quota = memoryQuota(() => Date.UTC(2026, 11, 6, 12));

  const customAiPlugin = {
    name: "ai-row",
    Config: svcAi.Config,
    apply(ctx: Context, config: svcAi.Config) {
      mounts++;
      const { meter, dispose } = quota.register(svcAi.aiMeter(config));
      ctx.effect(
        () => () => {
          disposes++;
          dispose();
        },
        "meter",
      );
      const completer: svcAi.Completer = {
        provider: "Fake",
        get model() {
          return config.model.get();
        },
        async chat(req) {
          if (releaseChat) {
            const gate = new Promise<void>((r) => {
              releaseChat = r;
            });
            await gate;
          }
          return { text: `ok:${config.model.get()}:${req.maxTokens}`, model: config.model.get(), tokens: 10, cut: false };
        },
      };
      activeProvider = svcAi.aiProvider({
        config,
        city: CITY,
        keys: new KeyState("sk-test"),
        completer,
        meter,
        is,
      });
    },
  };

  const root = new Context();
  await root.use(PolLoader, { modules: { "@test/ai": async () => customAiPlugin } });
  const loader = root.loader;
  await loader.create({
    id: "ai",
    name: "@test/ai",
    config: { base: "https://api.deepseek.com", model: "m-v1", tokensPerDay: 10, running: 1 },
  });
  try {
    const firstFiber = loader.resolve("ai").innerFiber;
    expect(mounts).toBe(1);
    expect(Boolean(firstFiber)).toBe(true);
    expect(activeProvider?.allows?.(VISITOR)).toBe(false);

    releaseChat = () => {};
    const inflight = activeProvider?.call("chat", { messages: [{ role: "user", content: "hi" }] }, { asker: ANA, to: CITY });
    await Promise.resolve();

    await loader.update("ai", {
      config: {
        base: "https://api.deepseek.com",
        model: "m-v2",
        who: "anyone",
        tokensPerDay: 50,
        running: 2,
        defaultTokens: 777,
      },
    });
    expect(mounts).toBe(1);
    expect(disposes).toBe(0);
    expect(Object.is(loader.resolve("ai").innerFiber, firstFiber)).toBe(true);
    expect(activeProvider?.allows?.(VISITOR)).toBe(true);

    const finishFirst = releaseChat;
    releaseChat = undefined;
    const second = await activeProvider?.call("chat", { messages: [{ role: "user", content: "yo" }] }, { asker: VISITOR, to: CITY });
    expect(second).toMatchObject({ text: "ok:m-v2:777", model: "m-v2" });

    finishFirst?.();
    await expect(inflight).resolves.toMatchObject({ model: "m-v2" });
    expect(quota.overview().meters[0]?.perPerson).toBe(50);

    await loader.update("ai", {
      config: { base: "https://other.example/v1", model: "m-v2", tokensPerDay: 50, running: 2 },
    });
    expect(disposes).toBe(1);
    expect(mounts).toBe(2);
  } finally {
    await root.fiber.dispose();
  }
});

test("PolLoader hot-updates svc-agent sandboxEgress across undefined, integrations, and none and drains VM leases before closing SQLite on remount", async () => {
  const badEgress = svcAgent.Config["~standard"].validate({ sandboxEgress: "bogus" });
  expect("issues" in badEgress && badEgress.issues?.length).toBe(1);

  const dir = mkdtempSync(join(tmpdir(), "pol-svc-agent-cordis-"));
  const storage = new Storage(dir);
  const vm = createPiVm(join(dir, "vms"));
  const quota = memoryQuota(() => Date.UTC(2026, 11, 6, 12));
  cityKeys(dir, CITY).write("exe", "exe1_live_tok");
  cityKeys(dir, CITY).write("deepseek", "ds_live_tok");

  let parkNext = false;
  let rmDelayed = false;
  let rmFinishedCount = 0;
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url.includes("api.deepseek.com")) {
      if (!String(init?.body).includes('"role":"tool"')) {
        const inspect = { id: "inspect", type: "function", function: { name: "ls", arguments: "{}" } };
        return Response.json({
          model: "deepseek-flash",
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          choices: [{ finish_reason: "tool_calls", message: { content: "", tool_calls: [inspect] } }],
        });
      }
      if (parkNext) {
        parkNext = false;
        return Response.json({
          model: "deepseek-flash",
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "park_1",
                    type: "function",
                    function: {
                      name: "pol_ask_owner",
                      arguments: JSON.stringify({ prompt: "Which format?", options: ["Short", "Long"] }),
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      return Response.json({
        model: "deepseek-flash",
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      });
    }
    const body = typeof init?.body === "string" ? init.body : "";
    if (rmDelayed && body.startsWith("rm ")) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      const res = await vm.fetcher(input, init);
      rmFinishedCount++;
      return res;
    }
    return vm.fetcher(input, init);
  });

  const root = new Context();
  const svc = new SvcRegistry(root);
  class TestRecords extends Service {
    readonly storage = storage;
    constructor(ctx: Context) {
      super(ctx, "records");
    }
  }
  class TestCities extends Service {
    constructor(ctx: Context) {
      super(ctx, "cities");
    }
    city() {
      return CITY;
    }
    site() {
      return "https://polis.exe.xyz";
    }
    state() {
      return {
        open: true,
        closed: false,
        name: "Test",
        residents: new Set([ANA, COORD]),
        roles: new Map([[COORD, new Set(["coordinator"])]]),
        seatDids: new Map(),
        invites: new Map(),
        apps: new Map(),
        keys: [],
      };
    }
    terms() {
      return new Map();
    }
    async put() {
      return { stat: "ok" };
    }
    async putRecord() {
      return { stat: "ok" };
    }
    async remove() {
      return { stat: "ok" };
    }
  }
  class TestQuota extends Service {
    readonly city = {};
    constructor(ctx: Context) {
      super(ctx, "quota");
    }
    meter(spec: Parameters<typeof quota.register>[0]) {
      return quota.register(spec).meter;
    }
  }
  class TestHttp extends Service {
    constructor(ctx: Context) {
      super(ctx, "http");
    }
    mount(route: { readonly handle: (req: Request, rest: string) => Promise<Response> }) {
      vm.attach({
        handle: (req) => {
          const rest = new URL(req.url).pathname.replace(/^\/\.well-known\/pol-agent-gate\/?/, "");
          return route.handle(req, rest);
        },
      });
      return () => undefined;
    }
  }
  new TestRecords(root);
  new TestCities(root);
  new TestQuota(root);
  new TestHttp(root);

  await root.use(PolLoader, { modules: { "@pol/svc-agent": async () => svcAgent } });
  const loader = root.loader;
  const baseCfg = {
    base: "https://api.deepseek.com",
    keyEnv: "POL_NONE_AI",
    exeBase: "https://exe.example",
    exeTokenEnv: "POL_NONE_EXE",
  };

  const runJobAndWait = async (ask: string): Promise<void> => {
    const provider = svc.services.get(CITY, "agent");
    if (!provider) throw new Error("missing agent provider");
    const started = await provider.call("start", { ask }, { asker: COORD, to: CITY });
    const jobId = String(started.job);
    for (let i = 0; i < 60; i++) {
      const snap = (await provider.call("view", { job: jobId }, { asker: COORD, to: CITY })) as { meta: { state: string } };
      if (snap.meta.state === "done" || snap.meta.state === "failed") {
        expect(snap.meta.state).toBe("done");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("job timed out");
  };

  try {
    await loader.create({ id: "agent", name: "@pol/svc-agent", config: baseCfg });
    const firstFiber = loader.resolve("agent").innerFiber;
    const current = svc.services.get(CITY, "agent");
    if (!current) throw new Error("missing agent provider");
    await expect(current.call("start", { ask: "Private assistant", bot: "pol" }, { asker: ANA, to: CITY })).rejects.toMatchObject({
      word: "deny",
    });
    expect(vm.rawCommands.some((cmd) => cmd.startsWith("cp "))).toBe(false);

    await runJobAndWait("First with default none egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");

    await loader.update("agent", { config: { ...baseCfg, sandboxEgress: "all" } });
    expect(Object.is(loader.resolve("agent").innerFiber, firstFiber)).toBe(true);

    await runJobAndWait("Second with explicit all egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=all");

    await loader.update("agent", { config: { ...baseCfg, sandboxEgress: "integrations" } });
    expect(Object.is(loader.resolve("agent").innerFiber, firstFiber)).toBe(true);

    await runJobAndWait("Third with explicit integrations egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");

    await loader.update("agent", { config: baseCfg });
    expect(Object.is(loader.resolve("agent").innerFiber, firstFiber)).toBe(true);

    await runJobAndWait("Fourth restored from integrations to default none egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");

    await loader.update("agent", { config: { ...baseCfg, sandboxEgress: "all", maxSteps: -1 } });
    expect(Object.is(loader.resolve("agent").innerFiber, firstFiber)).toBe(true);

    await runJobAndWait("Fifth after rejected volatile update preserves default none egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");

    await loader.update("agent", { config: { ...baseCfg, sandboxEgress: "none" } });
    expect(Object.is(loader.resolve("agent").innerFiber, firstFiber)).toBe(true);

    await runJobAndWait("Sixth with hot-restricted none egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");

    parkNext = true;
    const provider = svc.services.get(CITY, "agent");
    if (!provider) throw new Error("missing agent provider");
    const parked = await provider.call("start", { ask: "Park with active leased VM" }, { asker: ANA, to: CITY });
    const parkedId = String(parked.job);
    for (let i = 0; i < 60; i++) {
      const snap = (await provider.call("view", { job: parkedId }, { asker: ANA, to: CITY })) as { meta: { state: string } };
      if (snap.meta.state === "waiting_approval") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const countLeases = (): number => {
      const db = new DatabaseSync(svcAgent.agentDbPath(dir));
      try {
        const row = db.prepare("select count(*) as n from agent_sandbox_leases").get();
        return Number(row?.n ?? -1);
      } finally {
        db.close();
      }
    };
    expect(((await provider.call("view", { job: parkedId }, { asker: ANA, to: CITY })) as { meta: { state: string } }).meta.state).toBe(
      "waiting_approval",
    );
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp "))).toHaveLength(5);
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("rm "))).toHaveLength(3);
    expect(countLeases()).toBe(2);

    rmDelayed = true;
    await loader.update("agent", { config: { ...baseCfg, exeBase: "https://exe2.example" } });
    expect(rmFinishedCount).toBe(2);
    expect(countLeases()).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    await root.fiber.dispose();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
