import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PolLoader } from "@pol/boot";
import { isVolatile } from "@pol/boot/config";
import * as svcAgent from "@pol/svc-agent";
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
import { Context, createVolatile, updateVolatile } from "cordis";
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
    isVolatile(agent.sandboxEnabled),
    isVolatile(agent.sandboxEgress),
  ]).toEqual([true, true, true, true, true, true]);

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
