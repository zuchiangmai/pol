import { Context, type Fiber, FiberError, FiberState, type Plugin } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type ModuleTable, PolLoader } from "../src/index.ts";

const { PENDING, LOADING, ACTIVE, FAILED, DISPOSED, UNLOADING } = FiberState;

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const roots: Context[] = [];

function createRoot(): Context {
  const ctx = new Context();
  roots.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (roots.length > 0) {
    await roots.pop()?.fiber.dispose();
  }
});

describe("Cordis kernel lifecycle and reflection regressions", () => {
  test("rejects ctx.plugin() during parent UNLOADING without leaking a zero-fiber runtime", async () => {
    const root = createRoot();
    const depProvider = root.use((ctx) => {
      ctx.provide("depSvc", { ok: true });
    });
    await depProvider;

    const childPlugin = { name: "unloading-child", apply() {} };
    let caughtError: unknown;

    const parentFiber = root.use({
      name: "unloading-parent",
      inject: ["depSvc"],
      apply(ctx) {
        ctx.effect(() => () => {
          try {
            ctx.plugin(childPlugin);
          } catch (err) {
            caughtError = err;
          }
        });
      },
    });
    await parentFiber;
    expect(parentFiber.state).toBe(ACTIVE);

    await depProvider.dispose();
    await parentFiber;
    expect(parentFiber.state).toBe(PENDING);
    expect(caughtError).toBeInstanceOf(FiberError);
    expect((caughtError as FiberError).code).toBe("INACTIVE_EFFECT");
    expect(root.registry.has(childPlugin)).toBe(false);
    expect(root.registry.get(childPlugin)).toBeUndefined();
  });

  test("skips dying internal/update listeners and surfaces reload errors when update() runs during UNLOADING", async () => {
    const root = createRoot();
    const dyingListenerCalls: Array<{ cfg: number; state: FiberState; uid: number | null }> = [];

    const v1: Plugin.Object<number> = {
      name: "replaceable",
      apply(ctx) {
        ctx.on("internal/update", function (this: Fiber, next: number) {
          dyingListenerCalls.push({ cfg: next, state: this.state, uid: this.uid });
        });
      },
    };

    const v2Broken: Plugin.Object<number> = {
      name: "replaceable-v2",
      apply(_ctx, cfg) {
        throw new Error(`reload exploded on config=${cfg}`);
      },
    };

    const fiber = root.use(v1, 1);
    await fiber;
    expect(fiber.state).toBe(ACTIVE);
    expect(fiber.effectiveConfig).toBe(1);

    root.registry.replace(v1, v2Broken);
    expect(fiber.state).toBe(UNLOADING);

    let updateError: unknown;
    try {
      await fiber.update(2);
    } catch (err) {
      updateError = err;
    }

    await expect(fiber.await()).rejects.toThrow("reload exploded on config=2");
    expect(fiber.state).toBe(FAILED);
    expect(dyingListenerCalls).toEqual([]);
    expect(updateError).toBeInstanceOf(Error);
    expect((updateError as Error).message).toContain("reload exploded on config=2");
  });

  test("waits for async LOADING before invoking internal/update and never settles early on failed startup", async () => {
    const root = createRoot();
    const loadGate = deferred<void>();
    const entered = deferred<void>();
    const updateCalls: Array<{ step: number; state: FiberState }> = [];

    const fiber = root.use(
      async (ctx, _cfg: { step: number }) => {
        ctx.on("internal/update", function (this: Fiber, next: { step: number }) {
          updateCalls.push({ step: next.step, state: this.state });
        });
        entered.resolve();
        await loadGate.promise;
      },
      { step: 1 },
    );

    await entered.promise;
    expect(fiber.state).toBe(LOADING);

    let settledWhileLoading = false;
    const updateTask = fiber.update({ step: 2 }).then(
      () => {
        if (fiber.state === LOADING) settledWhileLoading = true;
      },
      (err) => {
        if (fiber.state === LOADING) settledWhileLoading = true;
        throw err;
      },
    );

    await Promise.resolve();
    await Promise.resolve();
    expect(settledWhileLoading).toBe(false);
    expect(updateCalls).toEqual([]);
    expect(fiber.effectiveConfig).toEqual({ step: 1 });

    loadGate.reject(new Error("initial startup failed"));
    await expect(updateTask).rejects.toThrow("initial startup failed");
    await expect(fiber.await()).rejects.toThrow("initial startup failed");
    expect(fiber.state).toBe(FAILED);
    expect(updateCalls).toEqual([]);
    expect(settledWhileLoading).toBe(false);
  });

  test("delivers a deferred update after async LOADING transitions to ACTIVE", async () => {
    const root = createRoot();
    const loadGate = deferred<void>();
    const entered = deferred<void>();
    const seen: Array<{ step: number; state: FiberState }> = [];

    const fiber = root.use(
      async (ctx, _cfg: { step: number }) => {
        ctx.on("internal/update", function (this: Fiber, next: { step: number }) {
          seen.push({ step: next.step, state: this.state });
        });
        entered.resolve();
        await loadGate.promise;
      },
      { step: 1 },
    );

    await entered.promise;
    const first = fiber.update({ step: 2 });
    const second = fiber.update({ step: 3 });

    await Promise.resolve();
    expect(seen).toEqual([]);
    expect(fiber.effectiveConfig).toEqual({ step: 1 });

    loadGate.resolve();
    await Promise.all([first, second]);
    await fiber;
    expect(fiber.state).toBe(ACTIVE);
    expect(seen).toEqual([{ step: 3, state: ACTIVE }]);
    expect(fiber.effectiveConfig).toEqual({ step: 3 });
  });

  test("skips internal/update when internal/commit or options.commit disposes or restarts the fiber synchronously", async () => {
    const root = createRoot();
    const updateCallsOnDisposed: Array<{ uid: number | null; state: FiberState }> = [];

    const fiber = root.use((ctx, _cfg: number) => {
      ctx.on("internal/update", function (this: Fiber) {
        updateCallsOnDisposed.push({ uid: this.uid, state: this.state });
      });
    }, 0);
    await fiber;

    root.on("internal/commit", (target) => {
      if (target === fiber) {
        void fiber.dispose();
      }
    });

    await fiber.update(1).catch(() => {});
    await fiber.await();

    expect(fiber.state).toBe(DISPOSED);
    expect(updateCallsOnDisposed).toEqual([]);

    const updateCallsAfterRestart: FiberState[] = [];
    const restarted = root.registry.use(
      (ctx, _cfg: number) => {
        ctx.on("internal/update", function (this: Fiber) {
          updateCallsAfterRestart.push(this.state);
        });
      },
      0,
      {
        commit() {
          void this.restart();
        },
      },
    );
    await restarted;
    await restarted.update(2);
    await restarted;
    expect(restarted.state).toBe(ACTIVE);
    expect(restarted.effectiveConfig).toBe(2);
    expect(updateCallsAfterRestart).toEqual([]);
  });

  test("skips domain event listeners once a fiber begins draining its own disposables while keeping provider listeners alive during dependent teardown", async () => {
    const root = createRoot();
    const ping = Symbol("drain-ping");
    const depGate = deferred<void>();
    const depEntered = deferred<void>();
    const providerReceived: string[] = [];

    const provider = root.use((ctx) => {
      ctx.provide("busSvc", { ok: true });
      ctx.on(ping, (tag: string) => {
        providerReceived.push(tag);
      });
    });
    await provider;

    const consumer = root.use({
      inject: ["busSvc"],
      apply(ctx) {
        ctx.effect(() => async () => {
          depEntered.resolve();
          await depGate.promise;
          ctx.emit(ping, "from-draining-consumer");
        });
      },
    });
    await consumer;

    const disposingProvider = provider.dispose();
    await depEntered.promise;
    depGate.resolve();
    await disposingProvider;
    await consumer;
    expect(providerReceived).toEqual(["from-draining-consumer"]);

    const ownTeardownGate = deferred<void>();
    const ownTeardownStarted = deferred<void>();
    const drainedListener = vi.fn();
    const standalone = root.use((ctx) => {
      ctx.on(ping, drainedListener);
      ctx.effect(() => async () => {
        ownTeardownStarted.resolve();
        await ownTeardownGate.promise;
      });
    });
    await standalone;

    const disposingStandalone = standalone.dispose();
    await ownTeardownStarted.promise;
    root.emit(ping, "during-own-drain");
    ownTeardownGate.resolve();
    await disposingStandalone;
    expect(drainedListener).not.toHaveBeenCalled();
  });

  test("clears reflect.props[name] after the last isolated service provision disposes so accessors can reuse the name", async () => {
    const root = createRoot();
    const realmA = root.isolate("ephemeralProp");
    const realmB = root.isolate("ephemeralProp");

    const providerA = realmA.use((ctx) => {
      ctx.provide("ephemeralProp", { v: "A" });
    });
    const providerB = realmB.use((ctx) => {
      ctx.provide("ephemeralProp", { v: "B" });
    });
    await Promise.all([providerA, providerB]);

    await providerA.dispose();
    expect(() => root.accessor("ephemeralProp", { get: () => 42 })).toThrow(/already declared as service/);

    await providerB.dispose();
    expect(realmA.get("ephemeralProp")).toBeUndefined();
    expect(realmB.get("ephemeralProp")).toBeUndefined();

    expect(() => root.accessor("ephemeralProp", { get: () => 42 })).not.toThrow();
    expect(Reflect.get(root, "ephemeralProp")).toBe(42);
  });

  test("matches provisions by provision.isolate after a blocked isolation transfer instead of leaking stranded services across realms", async () => {
    const root = createRoot();
    let readInRealmBError: unknown;
    let readInRealmAValue: unknown;
    let directGetInRealmB: unknown;
    const realmASymbol = Symbol.for("cordis.isolate.sharedSvc@realmA");

    const modules: ModuleTable = {
      "mod-realm-b-owner": async () => ({
        name: "realm-b-owner",
        apply(owner: Context) {
          owner.provide("sharedSvc", { owner: "B" });
        },
      }),
      "mod-mover": async () => ({
        name: "mover",
        apply(owner: Context) {
          owner.provide("sharedSvc", { owner: "A" });
          owner.on("probe/read-self" as never, () => {
            directGetInRealmB = owner.get("sharedSvc");
            readInRealmAValue = Reflect.get(owner.isolate("sharedSvc", realmASymbol), "sharedSvc");
            try {
              Reflect.get(owner, "sharedSvc");
            } catch (err) {
              readInRealmBError = err;
            }
          });
        },
      }),
    };

    await root.use(PolLoader, { modules });
    await root.loader.create({
      id: "owner-b",
      name: "mod-realm-b-owner",
      isolate: { sharedSvc: "realmB" },
    });
    await root.loader.create({
      id: "mover",
      name: "mod-mover",
      isolate: { sharedSvc: "realmA" },
    });

    await root.loader.update("mover", { isolate: { sharedSvc: "realmB" } });
    (root as Context & { emit(name: string): void }).emit("probe/read-self");

    expect(directGetInRealmB).toEqual({ owner: "B" });
    expect(readInRealmAValue).toEqual({ owner: "A" });
    expect(readInRealmBError).toBeInstanceOf(Error);
    expect((readInRealmBError as Error).message).toContain('cannot get property "sharedSvc" without inject');
  });
});
