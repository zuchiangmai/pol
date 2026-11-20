// The city as apps read it on a new device (city.ts): its chain arrives long
// before the host's whole log has been copied, so ctx.city works out who holds
// what from the records as they arrive, and refresh() answers with what is here
// once the host has had REFRESH_WAIT_MS, instead of waiting for the whole copy.

import { Context } from "cordis";
import { expect, test } from "vitest";
import { CityService, REFRESH_WAIT_MS } from "../src/city.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

function device(sync: { now(q: object): Promise<void> }): { ctx: Context; city: CityService; queried: () => number } {
  const ctx = new Context();
  let queries = 0;
  ctx.provide("store");
  ctx.provide("sync");
  ctx.set("store", {
    query: async () => {
      queries += 1;
      return [];
    },
  });
  ctx.set("sync", sync);
  const city = new CityService(ctx, { city: CITY, label: "城" });
  return { ctx, city, queried: () => queries };
}

test("a governance record that arrives is folded at once, before any refresh: the city is loaded", async () => {
  const { ctx, city } = device({ now: () => new Promise<void>(() => {}) });
  expect(city.now().loaded).toBe(false);
  ctx.emit("store/batch", [{ type: "city/role", to: CITY }] as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(city.now().loaded).toBe(true);
  // A record for another city, or of another kind, changes nothing here.
  const other = device({ now: async () => {} });
  other.ctx.emit("store/batch", [{ type: "city/role", to: "did:zu:other" }] as never);
  other.ctx.emit("store/batch", [{ type: "ev/event", to: CITY }] as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(other.city.now().loaded).toBe(false);
});

test("the governance records that arrive together are folded once, not once for each", async () => {
  const { ctx, city, queried } = device({ now: () => new Promise<void>(() => {}) });
  ctx.emit("store/batch", [
    { type: "city/role", to: CITY },
    { type: "city/role", to: CITY },
    { type: "ev/event", to: CITY },
    { type: "city/role", to: CITY },
  ] as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(city.now().loaded).toBe(true);
  // One fold reads the chain and the invitations.
  expect(queried()).toBe(2);
});

test("refresh answers with what this device holds once the host has had its time, and two refreshes share one sync", async () => {
  let syncs = 0;
  const { city } = device({
    now: () => {
      syncs += 1;
      return new Promise<void>(() => {});
    },
  });
  const started = Date.now();
  const [a, b] = await Promise.all([city.refresh(), city.refresh()]);
  const took = Date.now() - started;
  expect(a.loaded && b.loaded).toBe(true);
  expect(took).toBeGreaterThanOrEqual(REFRESH_WAIT_MS - 50);
  expect(took).toBeLessThan(REFRESH_WAIT_MS + 1500);
  expect(syncs).toBe(1);
});

test("with a host that answers, refresh waits for it and folds again", async () => {
  let done = false;
  const { city, queried } = device({
    now: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      done = true;
    },
  });
  const view = await city.refresh();
  expect(done).toBe(true);
  expect(view.loaded).toBe(true);
  // Folded once, after the host, reading the chain and the invitations.
  expect(queried()).toBe(2);
});
