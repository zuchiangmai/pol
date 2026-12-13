import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { loadThemePart } from "../src/lazy.ts";

test("a deferred theme part never registers after the owner's teardown starts", async () => {
  const ctx = new Context();
  const start = vi.fn(() => () => {});
  const warn = vi.fn();
  const cancel = loadThemePart(ctx, Promise.resolve("page"), start, warn);
  await ctx.fiber.dispose();
  cancel();
  expect(start).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

test("a theme switch during registration immediately removes the new part once", async () => {
  const ctx = new Context();
  const removed = vi.fn();
  const warn = vi.fn();
  const cancel = loadThemePart(
    ctx,
    Promise.resolve("page"),
    () => {
      cancel();
      return removed;
    },
    warn,
  );
  await Promise.resolve();
  expect(removed).toHaveBeenCalledOnce();
  cancel();
  expect(removed).toHaveBeenCalledOnce();
  expect(warn).not.toHaveBeenCalled();
  await ctx.fiber.dispose();
});

test("an error in a loaded theme part reaches the owning plugin", async () => {
  const ctx = new Context();
  const failure = new Error("unable to draw");
  const warn = vi.fn();
  const cancel = loadThemePart(
    ctx,
    Promise.resolve("page"),
    () => {
      throw failure;
    },
    warn,
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(warn).toHaveBeenCalledWith(failure);
  cancel();
  await ctx.fiber.dispose();
});
