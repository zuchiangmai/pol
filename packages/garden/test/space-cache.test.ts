// A person's space as the shell and 设置 ask for it on every redraw (device.ts `of`): the host is asked once in a
// while, not on each redraw, and a garden record of that person makes the next asking go to the host again.

import { Context } from "cordis";
import { expect, test } from "vitest";
import GardenClient from "../src/device.ts";

const ADA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

test("a space is asked of the host once, until a garden record of that person comes", async () => {
  const ctx = new Context();
  let asked = 0;
  ctx.provide("slots");
  ctx.set("slots", { register: () => () => {} });
  ctx.provide("link");
  ctx.set("link", {
    fetch: async () => {
      asked++;
      return new Response(JSON.stringify({ name: asked === 1 ? null : "ada", used: 0, quota: 1, resident: true }), { status: 200 });
    },
  });
  const garden = new GardenClient(ctx, { origin: "http://host.test", city: "did:zu:city", label: "城" });
  const [a, b] = await Promise.all([garden.of(ADA), garden.of(ADA)]);
  expect(a.name).toBe(null);
  expect(b.name).toBe(null);
  expect((await garden.of(ADA)).name).toBe(null);
  expect(asked).toBe(1);
  // Ada takes a name: the next asking reads it.
  ctx.emit("store/changed", { type: "garden/name", by: ADA } as never);
  expect((await garden.of(ADA)).name).toBe("ada");
  expect(asked).toBe(2);
});

test("an answer read while a name was on its way is forgotten once the host has its word", async () => {
  const ctx = new Context();
  let named = false;
  let asked = 0;
  ctx.provide("slots");
  ctx.set("slots", { register: () => () => {} });
  ctx.provide("link");
  ctx.set("link", {
    fetch: async () => {
      asked++;
      return new Response(JSON.stringify({ name: named ? "ada" : null, used: 0, quota: 1, resident: false }), { status: 200 });
    },
  });
  const garden = new GardenClient(ctx, { origin: "http://host.test", city: "did:zu:city", label: "城" });
  // The record is kept on the device, then asked about before the host has taken it.
  ctx.emit("store/changed", { type: "garden/name", by: ADA } as never);
  expect((await garden.of(ADA)).name).toBe(null);
  named = true;
  expect((await garden.of(ADA)).name).toBe(null);
  garden.forget(ADA);
  expect((await garden.of(ADA)).name).toBe("ada");
  expect(asked).toBe(2);
});
