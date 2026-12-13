import { Context, type Fiber, FiberState } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import { field, fields } from "../src/config.ts";

function root() {
  const ctx = new Context();
  onTestFinished(() => ctx.fiber.dispose());
  return ctx;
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
