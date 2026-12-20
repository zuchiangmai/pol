import { Context } from "cordis";
import { expect, test } from "vitest";
import { CityService } from "../src/city.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const CLOSED_AT = Date.UTC(2026, 10, 20, 9);

interface Card {
  readonly name: string;
  readonly closed?: number;
}

function device(): { ctx: Context; city: CityService; sign(card: Card): void; asked: () => number } {
  const ctx = new Context();
  let card: Card = { name: "海边村" };
  let asked = 0;
  ctx.provide("store");
  ctx.set("store", {
    query: async () => [],
    localQuery: async (q: { by?: string; type?: string }) => {
      asked += 1;
      return q.type === "pol/city" && q.by === CITY ? [{ header: { by: CITY, to: CITY, type: "pol/city", key: "card" }, body: card }] : [];
    },
  });
  const city = new CityService(ctx, { city: CITY, label: "城", freshMs: 5_000 });
  return {
    ctx,
    city,
    sign(next) {
      card = next;
      ctx.emit("store/batch", [{ by: CITY, to: CITY, type: "pol/city", key: "card" }] as never);
    },
    asked: () => asked,
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

test("an open city's view says nothing of closing", async () => {
  const { city } = device();
  await tick();
  expect((await city.settled()).closed).toBeUndefined();
});

test("a card that says closed is read at once, from this device, and the source tells its listeners", async () => {
  const { city, sign } = device();
  await tick();
  const seen: (number | undefined)[] = [];
  const off = city.source.subscribe(() => seen.push(city.source.getSnapshot().closed));
  sign({ name: "海边村", closed: CLOSED_AT });
  await city.settled();
  expect(city.now().closed).toBe(CLOSED_AT);
  expect(city.source.getSnapshot().closed).toBe(CLOSED_AT);
  sign({ name: "海边村" });
  await city.settled();
  expect(city.now().closed).toBeUndefined();
  expect(seen).toEqual([CLOSED_AT, undefined]);
  off();
});

test("a closed card already on the device is known before any refresh, with no host to ask", async () => {
  const ctx = new Context();
  ctx.provide("store");
  ctx.set("store", {
    query: async () => [],
    localQuery: async () => [
      { header: { by: CITY, to: CITY, type: "pol/city", key: "card" }, body: { name: "海边村", closed: CLOSED_AT } },
    ],
  });
  const city = new CityService(ctx, { city: CITY, label: "城", freshMs: 5_000 });
  await tick();
  expect((await city.settled()).closed).toBe(CLOSED_AT);
});

test("another city's card, or another kind of record, is not read again", async () => {
  const { ctx, city, asked } = device();
  await tick();
  const before = asked();
  ctx.emit("store/batch", [{ by: "did:zu:other", to: "did:zu:other", type: "pol/city", key: "card" }] as never);
  ctx.emit("store/batch", [{ by: "did:zu:someone", to: CITY, type: "ev/event", key: "e1" }] as never);
  await city.settled();
  expect(asked()).toBe(before);
});

test("a store that cannot read leaves the city open and settled() still answers", async () => {
  const ctx = new Context();
  ctx.provide("store");
  ctx.set("store", {
    query: async () => [],
    localQuery: async () => {
      throw new Error("broken");
    },
  });
  const city = new CityService(ctx, { city: CITY, label: "城", freshMs: 5_000 });
  await tick();
  expect((await city.settled()).closed).toBeUndefined();
});

test("when configured with placeholder label, CityService upgrades CityView.label from the signed pol/city card", async () => {
  const ctx = new Context();
  ctx.provide("store");
  ctx.set("store", {
    query: async () => [],
    localQuery: async (q: { by?: string; type?: string }) =>
      q.type === "pol/city" && q.by === CITY
        ? [{ header: { by: CITY, to: CITY, type: "pol/city", key: "card" }, body: { name: "ZuChiangMai" } }]
        : [],
  });
  const city = new CityService(ctx, { city: CITY, label: "This city", freshMs: 5_000 });
  await tick();
  expect((await city.settled()).label).toBe("ZuChiangMai");
  expect(city.now().label).toBe("ZuChiangMai");
});
