import { Context, CordisError, type Fiber, type FiberState } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { field, fields } from "../src/config.ts";
import { boot, type ModuleTable, type Profile, REQUIRED } from "../src/index.ts";

const PENDING = 0 as FiberState.PENDING;
const ACTIVE = 2 as FiberState.ACTIVE;
const DISPOSED = 4 as FiberState.DISPOSED;

const roots: Context[] = [];

function createRoot(): Context {
  const ctx = new Context();
  roots.push(ctx);
  return ctx;
}

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
} {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(async () => {
  while (roots.length > 0) {
    const ctx = roots.pop();
    await ctx?.fiber.dispose();
  }
});

describe("Cordis lifecycle hardening (#382 / DSH P2)", () => {
  test("defect 1: cleanup callback registering ctx.effect during dependency-loss UNLOADING is rejected with INACTIVE_EFFECT and leaks zero effects", async () => {
    const ctx = createRoot();
    const provider = ctx.use((owner) => {
      owner.provide("depSvc", { ok: true });
    });
    await provider;

    let lateError: unknown;
    const leakedDisposer = vi.fn();
    const consumer = ctx.use(
      {
        name: "consumer",
        inject: ["depSvc"],
        apply(owner: Context) {
          owner.effect(
            () => () => {
              try {
                owner.effect(() => leakedDisposer, "leaked-during-unload");
              } catch (err) {
                lateError = err;
              }
            },
            "primary-effect",
          );
        },
      },
      undefined,
    );
    await consumer;
    expect(consumer.state).toBe(ACTIVE);

    await provider.dispose();
    await consumer;

    expect(consumer.uid).not.toBeNull();
    expect(consumer.state).toBe(PENDING);
    expect(lateError).toBeInstanceOf(CordisError);
    expect((lateError as CordisError).code).toBe("INACTIVE_EFFECT");
    expect(consumer.getEffects()).toEqual([]);
  });

  test("defect 2: throwing internal/plugin listener during fiber disposal is isolated and never aborts effect or option teardown", async () => {
    const ctx = createRoot();
    ctx.on("internal/plugin", (f) => {
      if (f.uid === null) {
        throw new Error("observer exploded during teardown");
      }
    });

    const cleanedUp = vi.fn();
    const optionDisposed = vi.fn();
    const child = ctx.registry.use(
      {
        name: "victim",
        apply(owner: Context) {
          owner.provide("victimSvc", { alive: true });
          owner.effect(() => cleanedUp, "victim-cleanup");
        },
      },
      undefined,
      { dispose: optionDisposed },
    );
    await child;
    expect(ctx.get("victimSvc")).toEqual({ alive: true });

    await child.dispose();

    expect(cleanedUp).toHaveBeenCalledTimes(1);
    expect(optionDisposed).toHaveBeenCalledTimes(1);
    expect(child.state).toBe(DISPOSED);
    expect(ctx.get("victimSvc")).toBeUndefined();
    const loggedErrors = ctx.logger.buffer.filter((m) => m.type === "error");
    expect(loggedErrors.length).toBeGreaterThan(0);
  });

  test("reentrant owner unload triggered synchronously inside active effect setup still tears down collected disposables", async () => {
    const ctx = createRoot();
    const innerDisposed = vi.fn();
    const consumer = ctx.use({
      name: "reentrant-consumer",
      apply() {},
    });
    await consumer;
    expect(consumer.state).toBe(ACTIVE);

    let disposeSelf: Promise<void> | undefined;
    consumer.effect(function* () {
      yield innerDisposed;
      disposeSelf = consumer.dispose();
    }, "reentrant-gen");

    await disposeSelf;
    expect(consumer.state).toBe(DISPOSED);
    expect(innerDisposed).toHaveBeenCalledTimes(1);
    expect(consumer.getEffects()).toEqual([]);
  });

  test("disposing a still-PENDING fiber drains pre-activation effects attached by internal/plugin observers", async () => {
    const ctx = createRoot();
    const preActivationCleanup = vi.fn();
    ctx.on("internal/plugin", (f) => {
      if (f.uid !== null && f.runtime?.name === "pending-target") {
        f.effect(() => preActivationCleanup, "pre-activation");
      }
    });

    const pending = ctx.use({
      name: "pending-target",
      inject: ["neverProvided"],
      apply() {},
    });
    expect(pending.state).toBe(PENDING);
    expect(pending.getEffects().map((e) => e.label)).toEqual(["pre-activation"]);

    await pending.dispose();
    expect(preActivationCleanup).toHaveBeenCalledTimes(1);
    expect(pending.state).toBe(DISPOSED);
    expect(pending.getEffects()).toEqual([]);
  });

  test("PolLoader.remove awaits async innerFiber effect teardown before resolving", async () => {
    let cleanupDone = false;
    const gate = deferred();
    const profile: Profile = {
      name: "remove-await",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            ...REQUIRED.device.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })),
            { op: "insert", row: { id: "slow-row", name: "mod-slow" } },
          ],
        },
      ],
    };
    const modules: ModuleTable = {
      ...Object.fromEntries(REQUIRED.device.map((id) => [`mod-${id}`, async () => ({ name: id, apply() {} })])),
      "mod-slow": async () => ({
        name: "slow",
        apply(owner: Context) {
          owner.effect(
            () => async () => {
              await gate.promise;
              cleanupDone = true;
            },
            "slow-cleanup",
          );
        },
      }),
    };
    const app = await boot(profile, [], { modules });
    try {
      const removing = app.loader.remove("slow-row");
      let removeResolved = false;
      void removing.then(() => {
        removeResolved = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(cleanupDone).toBe(false);
      expect(removeResolved).toBe(false);
      gate.resolve();
      await removing;
      expect(cleanupDone).toBe(true);
      expect(removeResolved).toBe(true);
    } finally {
      await app.dispose();
    }
  });
});

describe("Cordis config accessors (DSH P7: rawConfig, effectiveConfig, resolveConfig)", () => {
  const SampleSchema = fields<{ label: string; retries: number }>({
    label: field.string("default-label"),
    retries: field.integer(0, 10, 3),
  });

  test("rawConfig, effectiveConfig, and resolveConfig preserve running identity and validate candidates without side effects", async () => {
    const ctx = createRoot();
    const seenConfigs: Array<{ label?: string; retries?: number }> = [];
    const raw: { label?: string; retries?: number } = { label: "initial" };
    const fiber = ctx.use(
      {
        name: "cfg-plugin",
        Config: SampleSchema,
        apply(_owner: Context, cfg: { label?: string; retries?: number }) {
          seenConfigs.push(cfg);
        },
      },
      raw,
    );
    await fiber;

    const running = seenConfigs[0];
    expect(running).toEqual({ label: "initial", retries: 3 });
    expect(fiber.rawConfig).toBe(raw);
    expect(fiber.effectiveConfig).toBe(running);

    const candidate = fiber.resolveConfig({ label: "preview", retries: 7 }) as {
      label: string;
      retries: number;
    };
    expect(candidate).toEqual({ label: "preview", retries: 7 });
    expect(fiber.rawConfig).toBe(raw);
    expect(fiber.effectiveConfig).toBe(running);

    expect(() => fiber.resolveConfig({ label: "bad", retries: 99 })).toThrow(/invalid config/);
    expect(fiber.rawConfig).toBe(raw);
    expect(fiber.effectiveConfig).toBe(running);
    expect(seenConfigs).toHaveLength(1);

    const stagedRaw = { label: "staged", retries: 5 };
    fiber.rawConfig = stagedRaw;
    expect(fiber.rawConfig).toBe(stagedRaw);
    expect(fiber.effectiveConfig).toBe(running);
    expect(seenConfigs).toHaveLength(1);

    fiber.restart();
    await fiber;
    expect(seenConfigs).toHaveLength(2);
    expect(fiber.effectiveConfig).toBe(seenConfigs[1]);
    expect(fiber.effectiveConfig).toEqual({ label: "staged", retries: 5 });
  });

  test("retained-instance internal/update publishes effectiveConfig only when non-superseded and un-rejected", async () => {
    const ctx = createRoot();
    const holdFirst = deferred();
    const failThird = deferred();
    const applied: number[] = [];

    const fiber = ctx.use((owner: Context, cfg: number) => {
      applied.push(cfg);
      owner.on("internal/update", (next: number) => {
        if (next === 1) return holdFirst.promise;
        if (next === 3) return failThird.promise;
        return undefined;
      });
    }, 0);
    await fiber;
    expect(fiber.effectiveConfig).toBe(0);

    const first = fiber.update(1);
    expect(fiber.effectiveConfig).toBe(0);
    const second = fiber.update(2);
    holdFirst.resolve();
    await Promise.all([first, second]);
    await fiber;
    expect(fiber.effectiveConfig).toBe(2);

    const third = fiber.update(3);
    failThird.reject(new Error("update rejected"));
    await third;
    await expect(fiber).rejects.toThrow("update rejected");
    expect(fiber.rawConfig).toBe(3);
    expect(fiber.effectiveConfig).toBe(2);
    expect(applied).toEqual([0]);
  });

  test("stale in-flight internal/update never overwrites effectiveConfig after rawConfig write, restart, or dispose, and delegated restart keeps reloaded identity", async () => {
    for (const action of ["raw", "restart", "dispose"] as const) {
      const ctx = createRoot();
      const gate = deferred();
      const seen: Array<{ value: number }> = [];
      const fiber = ctx.use(
        (owner: Context, cfg: { value: number }) => {
          seen.push(cfg);
          owner.on("internal/update", () => gate.promise);
        },
        { value: 0 },
      );
      await fiber;
      const stale = fiber.update({ value: 1 });
      if (action === "raw") fiber.rawConfig = { value: 2 };
      if (action === "restart") fiber.restart();
      if (action === "dispose") {
        const disposing = fiber.dispose();
        gate.resolve();
        await Promise.all([stale, disposing]);
        expect(fiber.effectiveConfig).toBe(seen.at(-1));
        continue;
      }
      gate.resolve();
      await stale;
      await fiber;
      expect(fiber.effectiveConfig).toBe(seen.at(-1));
    }

    const ctx = createRoot();
    const reloaded: Array<{ value?: number }> = [];
    const fiber = ctx.use((owner: Context, cfg: { value?: number }) => {
      reloaded.push(cfg);
      owner.on("internal/update", (_cfg, next) => next());
    }, {});
    await fiber;
    fiber.ctx.on("internal/config", (_target, next: () => { value?: number }) => ({ ...next() }));
    await fiber.update({ value: 9 });
    await fiber;
    expect(fiber.effectiveConfig).toBe(reloaded.at(-1));
  });

  test("pending fiber retains rawConfig without publishing effectiveConfig until dependencies arrive, and Spec wires options.config into resolveConfig", async () => {
    const ctx = createRoot();
    const pending = ctx.use(
      {
        name: "delayed",
        inject: ["delayedDep"],
        Config: SampleSchema,
        apply(_owner: Context, _cfg: { label?: string; retries?: number }) {},
      },
      { label: "first" },
    );
    expect(pending.effectiveConfig).toBeUndefined();
    await pending.update({ label: "second", retries: 4 });
    expect(pending.rawConfig).toEqual({ label: "second", retries: 4 });
    expect(pending.effectiveConfig).toBeUndefined();

    const dep = ctx.use((owner) => {
      owner.provide("delayedDep", {});
    });
    await dep;
    await pending;
    expect(pending.effectiveConfig).toEqual({ label: "second", retries: 4 });

    const profile: Profile = {
      name: "spec-cfg",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            ...REQUIRED.device.map((id) => ({
              op: "insert" as const,
              row: { id, name: `mod-${id}` },
            })),
            {
              op: "insert",
              row: {
                id: "sample",
                name: "mod-sample",
                config: { label: "from-spec" },
              },
            },
          ],
        },
      ],
    };
    const modules: ModuleTable = {
      ...Object.fromEntries(REQUIRED.device.map((id) => [`mod-${id}`, async () => ({ name: id, apply() {} })])),
      "mod-sample": async () => ({
        name: "sample",
        Config: SampleSchema,
        apply() {},
      }),
    };
    const app = await boot(profile, [], { modules });
    try {
      const inner = app.loader.resolve("sample").innerFiber as Fiber | undefined;
      expect(inner?.rawConfig).toEqual({ label: "from-spec" });
      expect(inner?.effectiveConfig).toEqual({
        label: "from-spec",
        retries: 3,
      });
      expect(
        inner?.resolveConfig({
          __rawValue: { label: "raw-unwrapped", retries: 2 },
        }),
      ).toEqual({
        label: "raw-unwrapped",
        retries: 2,
      });
    } finally {
      await app.dispose();
    }
  });
});
