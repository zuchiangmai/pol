import { ProjectionService } from "@pol/device";
import { Context } from "cordis";
import { expect, test } from "vitest";
import GardenClient from "../src/device.ts";

const ADA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

async function withProjections(ctx: Context): Promise<{ add(type: string, by: string, cid: string): Promise<void> }> {
  const held: {
    cid: { toString(): string };
    header: { type: string; by: string; key: string; at: number };
    body: Record<string, unknown>;
  }[] = [];
  ctx.provide("store");
  ctx.set("store", {
    query: async () => [...held],
  });
  await ctx.use(ProjectionService);
  return {
    async add(type: string, by: string, cid: string) {
      const header = { type, by, key: "ada", at: held.length + 1 };
      held.push({ cid: { toString: () => cid }, header, body: {} });
      ctx.emit("store/batch", [header as never]);
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}

test("a space is asked of the host once, until a garden record of that person comes", async () => {
  const ctx = new Context();
  let asked = 0;
  ctx.provide("views");
  ctx.set("views", { register: () => () => {} });
  ctx.provide("link");
  ctx.set("link", {
    fetch: async () => {
      asked++;
      return new Response(JSON.stringify({ name: asked === 1 ? null : "ada", used: 0, quota: 1, resident: true }), { status: 200 });
    },
  });
  const records = await withProjections(ctx);
  const garden = new GardenClient(ctx, { origin: "http://host.test", city: "did:zu:city", label: "城" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const [a, b] = await Promise.all([garden.of(ADA), garden.of(ADA)]);
  expect(a.name).toBe(null);
  expect(b.name).toBe(null);
  expect((await garden.of(ADA)).name).toBe(null);
  expect(asked).toBe(1);
  await records.add("garden/name", ADA, "cid-name-1");
  expect((await garden.of(ADA)).name).toBe("ada");
  expect(asked).toBe(2);
});

test("an answer read while a name was on its way is forgotten once the host has its word", async () => {
  const ctx = new Context();
  let named = false;
  let asked = 0;
  ctx.provide("views");
  ctx.set("views", { register: () => () => {} });
  ctx.provide("link");
  ctx.set("link", {
    fetch: async () => {
      asked++;
      return new Response(JSON.stringify({ name: named ? "ada" : null, used: 0, quota: 1, resident: false }), { status: 200 });
    },
  });
  const records = await withProjections(ctx);
  const garden = new GardenClient(ctx, { origin: "http://host.test", city: "did:zu:city", label: "城" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await records.add("garden/name", ADA, "cid-name-1");
  expect((await garden.of(ADA)).name).toBe(null);
  named = true;
  expect((await garden.of(ADA)).name).toBe(null);
  garden.forget(ADA);
  expect((await garden.of(ADA)).name).toBe("ada");
  expect(asked).toBe(2);
});

test("empty or missing DID never requests pol-garden/of and default city label is English", async () => {
  const ctx = new Context();
  let asked = 0;
  ctx.provide("views");
  ctx.set("views", { register: () => () => {} });
  ctx.provide("link");
  ctx.set("link", {
    fetch: async () => {
      asked += 1;
      return new Response("not found", { status: 404 });
    },
  });
  let currentDid: string | undefined;
  ctx.provide("keys");
  ctx.set("keys", { did: () => currentDid });

  const defaults = GardenClient.Config["~standard"].validate({}) as { value?: { label: string } };
  expect(defaults.value?.label).toBe("This city");

  const garden = new GardenClient(ctx, { origin: "http://host.test", city: "did:zu:city", label: "This city" });
  expect(await garden.mine()).toBeUndefined();
  currentDid = "";
  expect(await garden.mine()).toBeUndefined();
  currentDid = "   ";
  expect(await garden.mine()).toBeUndefined();
  await expect(garden.of("")).rejects.toThrow("non-empty DID");
  await expect(garden.of("   ")).rejects.toThrow("non-empty DID");
  expect(asked).toBe(0);
});
