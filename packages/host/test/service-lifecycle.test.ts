import { service } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test } from "vitest";
import type { Provider } from "../src/svc.ts";
import { SvcRegistry } from "../src/tree.ts";

const city = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const description = service({
  $type: "svc",
  name: "calendar",
  v: 1,
  calls: { read: { ret: { type: "map", fields: { count: { type: "integer" } } } } },
});

async function registry() {
  const root = new Context();
  onTestFinished(() => root.fiber.dispose());
  await root.use(SvcRegistry);
  const services = root.get("svc")?.services;
  if (!services) throw new Error("Missing service registry");
  return {
    install: (provider: Provider) =>
      root.use({
        name: "calendar",
        inject: ["svc"],
        apply(ctx) {
          ctx.svc.provide(city, provider);
        },
      }),
    current() {
      const registered = services.get(city, "calendar");
      if (!registered) throw new Error("Missing provider");
      return registered;
    },
  };
}

test("an old registration rejects new calls after reinstall while an accepted call can finish on its original receiver", async () => {
  const { install, current } = await registry();
  let finish!: () => void;
  const answer = new Promise<void>((resolve) => {
    finish = resolve;
  });
  class Calendar implements Provider {
    #description = description;
    #calls = 0;
    get description() {
      return this.#description;
    }
    get wards() {
      return { read: { allows: (who: string | undefined) => this.allows(who) } };
    }
    allows(who: string | undefined) {
      return who === city && !!this.#description;
    }
    async call() {
      const count = ++this.#calls;
      await answer;
      return { count };
    }
  }
  const calendar = new Calendar();
  const initial = install(calendar);
  await initial;
  const old = current();
  expect(old).toBeInstanceOf(Calendar);
  expect(Object.getPrototypeOf(old)).toBe(Calendar.prototype);
  expect(old.description).toBe(description);
  expect(old.wards?.read?.allows(city)).toBe(true);
  expect(old.allows?.(city)).toBe(true);
  const pending = old.call("read", {}, { to: city });
  const { call } = old;
  await initial.dispose();
  const replacement = install(calendar);
  await replacement;
  finish();
  await expect(pending).resolves.toEqual({ count: 1 });
  await expect(old.call("read", {}, { to: city })).rejects.toMatchObject({ word: "none" });
  await expect(call("read", {}, { to: city })).rejects.toMatchObject({ word: "none" });
  expect(old.allows?.(city)).toBe(false);
  await expect(current().call("read", {}, { to: city })).resolves.toEqual({ count: 2 });
});

test("the registry supports a frozen provider and detaches even calls taken out of the registration", async () => {
  const { install, current } = await registry();
  const original = Object.freeze({
    description,
    async call() {
      return { count: 1 };
    },
  });
  const mounted = install(original);
  await mounted;
  const { call } = current();
  await expect(call("read", {}, { to: city })).resolves.toEqual({ count: 1 });
  await mounted.dispose();
  await expect(call("read", {}, { to: city })).rejects.toMatchObject({ word: "none" });
});

test("unloading a service releases idle watchers and rejects stale watches", async () => {
  const { install, current } = await registry();
  const registration = install({
    description,
    call: async () => ({ count: 0 }),
    async *watch(_call, _input, _ctx, signal) {
      yield { count: 1 };
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    },
  });
  await registration;
  const { watch } = current();
  if (!watch) throw new Error("watch not available");
  const start = () => watch("read", {}, { to: city }, new AbortController().signal)[Symbol.asyncIterator]();
  const stream = start();
  expect((await stream.next()).value).toEqual({ count: 1 });
  const idle = stream.next();
  await registration.dispose();
  expect((await idle).done).toBe(true);
  expect(start).toThrow();
});

test("registry watches map uses a null prototype and rejects after unload", async () => {
  const { install, current } = await registry();
  const registration = install({
    description,
    call: async () => ({ count: 0 }),
    watches: {
      async *read(_input, _ctx, signal) {
        yield { count: 1 };
        if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      },
    },
  });
  await registration;
  const { watches } = current();
  if (!watches?.read) throw new Error("watches.read not available");
  expect(Object.getPrototypeOf(watches)).toBeNull();
  expect(watches["constructor"]).toBeUndefined();
  expect(watches["toString"]).toBeUndefined();
  const start = () => watches.read?.({}, { to: city }, new AbortController().signal)[Symbol.asyncIterator]();
  const stream = start();
  if (!stream) throw new Error("missing stream");
  expect((await stream.next()).value).toEqual({ count: 1 });
  const idle = stream.next();
  await registration.dispose();
  expect((await idle).done).toBe(true);
  expect(start).toThrow();
});
