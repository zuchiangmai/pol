import { Context, type EffectMeta, type Fiber, FiberState, type Plugin, symbols } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import { field, fields } from "../src/config.ts";

function root() {
  const ctx = new Context();
  onTestFinished(() => ctx.fiber.dispose());
  return ctx;
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a Harness registration keeps the canonical fiber across asynchronous activation, restart, and disposal", async () => {
  const ctx = root();
  const tick = Symbol("tick");
  const owners: Fiber[] = [];
  const onTick = vi.fn();
  const dispose = vi.fn();
  const plugin = {
    async apply(child: Context) {
      owners.push(child.fiber);
      await new Promise<void>((resolve) => setImmediate(resolve));
      child.on(tick, onTick);
      child.effect(() => dispose);
    },
  };
  const registration = ctx.plugin(plugin);
  expect(registration.state).toBe(FiberState.LOADING);
  const fiber = await registration;
  expect(fiber).toBe(owners[0]);
  expect(fiber).toBe(registration.ctx.fiber);
  expect(await registration.await()).toBe(fiber);
  expect(await registration).toBe(fiber);
  expect(Array.from(ctx.registry.get(plugin)?.fibers ?? [])[0]).toBe(fiber);
  ctx.emit(tick);
  expect(onTick).toHaveBeenCalledTimes(1);
  await fiber.restart();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(await registration).toBe(owners[1]);
  expect(owners[0]).toBe(owners[1]);
  ctx.emit(tick);
  expect(onTick).toHaveBeenCalledTimes(2);
  await registration.dispose();
  expect(dispose).toHaveBeenCalledTimes(2);
  expect(fiber.uid).toBeNull();
  expect(ctx.registry.has(plugin)).toBe(false);
  ctx.emit(tick);
  expect(onTick).toHaveBeenCalledTimes(2);
});

test("a Harness injection returns its owner and an rc.15 class registration returns its instance", async () => {
  const ctx = root();
  let owner: Fiber | undefined;
  const injected = await ctx.inject([], (child) => {
    owner = child.fiber;
  });
  expect(injected).toBe(owner);
  class Counter {
    readonly count = 3;
  }
  const registered = ctx.use(Counter);
  const instance = await registered;
  expect(instance).toBeInstanceOf(Counter);
  expect(instance?.count).toBe(3);
  expect(await registered.await()).toBe(instance);
  await injected.dispose();
  expect(injected.state).toBe(FiberState.DISPOSED);
  expect(registered.state).toBe(FiberState.ACTIVE);
});

test("invalid candidates throw at the Harness call site and reject through rc.15 without committing", async () => {
  const ctx = root();
  const Config = fields<{ amount: number }>({ amount: field.integer(0, 10, 0) });
  const model = { Config, apply(_ctx: Context, _config: { amount: number }) {} };
  const frames = () => ["loader"];
  const initial = { amount: 1 };
  const registration = ctx.registry.plugin(model, initial, frames);
  const harness = await registration;
  const component = ctx.use(model, initial);
  await component;
  expect(harness.options.getStack).toBe(frames);
  expect(component.runtime).toBe(harness.runtime);
  const committed = vi.fn();
  ctx.on("internal/commit", committed);
  expect(() => registration.update({ amount: -1 })).toThrow(/invalid config/);
  expect(() => harness.update({ amount: -1 })).toThrow(/invalid config/);
  await expect(component.update({ amount: -1 })).rejects.toThrow(/invalid config/);
  for (const fiber of [harness, component]) {
    expect(fiber.rawConfig).toBe(initial);
    expect(fiber.effectiveConfig).toEqual(initial);
    expect(fiber.state).toBe(FiberState.ACTIVE);
  }
  expect(committed).not.toHaveBeenCalled();
  await registration.update({ amount: 3 });
  expect(harness.effectiveConfig).toEqual({ amount: 3 });
  expect(component.effectiveConfig).toEqual(initial);
  expect(committed).toHaveBeenCalledTimes(1);
});

test.each(["use", "plugin"] as const)("rejected event listeners log the canonical %s owner", async (method) => {
  const ctx = root();
  const event = Symbol("listener");
  const reason = new Error("listener failed");
  const listen = (child: Context) => {
    child.on(event, async () => {
      throw reason;
    });
  };
  const registration = method === "use" ? ctx.use(listen) : ctx.plugin(listen);
  const result = await registration;
  ctx.emit(event);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const errors = ctx.logger.buffer.filter((message) => message.type === "error");
  expect(errors.map((message) => message.args[0])).toEqual([reason]);
  const logged = errors[0]?.fiber?.deref();
  expect(logged).toBe(registration.ctx.fiber);
  expect(logged).toBe(method === "use" ? registration : result);
});

test.each(["use", "plugin"] as const)("%s preserves the running config and exact reason when an update is refused", async (method) => {
  const ctx = root();
  const reasons = [undefined, null, 0, "", "plain", { code: 1 }, Symbol("thrown")];
  const apply = (owner: Context, _initial: number) => {
    owner.on("internal/update", (candidate: number) => {
      if (candidate < reasons.length) throw reasons[candidate];
    });
  };
  const registration = method === "use" ? ctx.use(apply, -1) : ctx.plugin(apply, -1);
  await registration;
  for (const [i, reason] of reasons.entries()) {
    await expect(registration.update(i)).rejects.toBe(reason);
    expect(registration.state).toBe(FiberState.ACTIVE);
    expect(registration.rawConfig).toBe(i);
    expect(registration.effectiveConfig).toBe(-1);
  }
  await registration.update(reasons.length);
  expect(registration.effectiveConfig).toBe(reasons.length);
});

test.each(["use", "plugin"] as const)("%s publishes a recovered service only after the new activation succeeds", async (method) => {
  const ctx = root();
  const entered = gate();
  const release = gate();
  const apply = async (owner: Context, ready: boolean) => {
    if (!ready) throw new Error("missing configuration");
    owner.provide("meter", { value: 42 });
    entered.resolve();
    await release.promise;
  };
  const registration = method === "use" ? ctx.use(apply, false) : ctx.plugin(apply, false);
  await expect(registration.await()).rejects.toThrow("missing configuration");
  expect(registration.state).toBe(FiberState.FAILED);
  const observe = vi.fn();
  const consumer = ctx.inject(["meter"], (child) => {
    observe(child.get("meter"));
  });
  const recovery = registration.update(true);
  try {
    await entered.promise;
    expect(registration.state).toBe(FiberState.LOADING);
    expect(ctx.get("meter")).toBeUndefined();
    expect(ctx.get("meter", false)).toEqual({ value: 42 });
    expect(consumer.state).toBe(FiberState.PENDING);
    expect(observe).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await recovery;
  }
  expect(registration.state).toBe(FiberState.ACTIVE);
  expect(ctx.get("meter")).toEqual({ value: 42 });
  await consumer;
  expect(observe).toHaveBeenCalledExactlyOnceWith({ value: 42 });
});

test("an empty aggregate error still reaches the log with its owner", async () => {
  const ctx = root();
  const reason = new AggregateError([], "no candidates");
  const owner = await ctx.plugin((child) => {
    child.logger.error(reason);
  });
  const errors = ctx.logger.buffer.filter((message) => message.type === "error");
  expect(errors).toHaveLength(1);
  expect(errors[0]?.args[0]).toBe(reason);
  expect(errors[0]?.fiber?.deref()).toBe(owner);
});

test("deleting a runtime drains every old registration without removing a replacement created during disposal", async () => {
  const ctx = root();
  const release = gate();
  const cleaned: string[] = [];
  const plugin: Plugin.Object<string> = {
    name: "example",
    apply(owner, label) {
      owner.effect(() => async () => {
        await release.promise;
        cleaned.push(label);
      });
    },
  };
  const first = await ctx.plugin(plugin, "first");
  const second = ctx.use(plugin, "second");
  await second;
  const previous: Plugin.Runtime | undefined = ctx.registry.get(plugin);
  let replacement: ReturnType<Context["plugin"]> | undefined;
  ctx.on("internal/plugin", (fiber) => {
    if (fiber === first && fiber.uid === null) replacement = ctx.plugin(plugin, "third");
  });
  try {
    expect(ctx.registry.delete(plugin)).toBe(previous);
    expect([first.uid, second.uid]).toEqual([null, null]);
    expect(cleaned).toEqual([]);
    expect(replacement).toBeDefined();
    const active = await replacement;
    expect(ctx.registry.get(plugin)).not.toBe(previous);
    expect(ctx.registry.get(plugin)?.fibers.length).toBe(1);
    expect(active?.state).toBe(FiberState.ACTIVE);
  } finally {
    release.resolve();
  }
  await Promise.all([first.await(), second.await()]);
  expect(cleaned.sort()).toEqual(["first", "second"]);
  expect(() => first.assertActive()).toThrow(expect.objectContaining({ code: "INACTIVE_EFFECT" }));
  expect(() => first.ctx.on(Symbol(), () => {})).toThrow(expect.objectContaining({ code: "INACTIVE_EFFECT" }));
  expect(ctx.registry.get(plugin)?.fibers.length).toBe(1);
});

test("a Harness owner can dispose its effect during setup and still wait for the collected teardown", async () => {
  const ctx = root();
  const release = gate();
  const finished = vi.fn();
  let owned: Promise<void> | undefined;
  const stop: () => Promise<void> = ctx.effect(() => {
    for (const dispose of ctx.fiber._disposables) {
      const info = (dispose as typeof dispose & { [symbols.effect]?: EffectMeta })[symbols.effect];
      if (info?.label === "session") owned = Promise.resolve(dispose()).then(finished);
    }
    return async () => release.promise;
  }, "session");
  expect(owned).toBeDefined();
  const joining = stop();
  await Promise.resolve();
  expect(finished).not.toHaveBeenCalled();
  release.resolve();
  await Promise.all([owned, joining]);
  expect(finished).toHaveBeenCalledTimes(1);
  expect(ctx.fiber.getEffects()).toEqual([]);
});

test("nested synchronous cleanup runs in reverse order and returns a joinable promise", async () => {
  const ctx = root();
  const order: string[] = [];
  const release = ctx.effect(function* () {
    yield () => order.push("first");
    yield ctx.effect(() => () => order.push("last"), "child");
  });
  expect(Reflect.get(release, symbols.effect)).toEqual({ label: "anonymous", children: [{ label: "child", children: [] }] });
  const done: Promise<void> = release();
  expect(order).toEqual(["last", "first"]);
  await done;
  await release();
  expect(order).toEqual(["last", "first"]);
});

test("owner disposal starts cancellation before a rejected Agent hook reports the outcome", async () => {
  const ctx = root();
  const job = new AbortController();
  const owner = await ctx.plugin((child) => {
    child.effect(() => () => job.abort(), "agent");
  });
  const fail = async () => {
    void owner.dispose();
    throw new Error("cancelled hook");
  };
  const outcome = await fail().catch(() => (job.signal.aborted ? "disposed" : "failed"));
  await owner.await();
  expect(outcome).toBe("disposed");
});
