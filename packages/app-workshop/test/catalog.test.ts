import { appId, shippedCatalogOf } from "@pol/contract/market";
import { expect, test } from "vitest";

test("shippedCatalogOf converts precompiled built-in entries into synchronous in-memory listings, defaults, and optionals", () => {
  const shipped = shippedCatalogOf([
    {
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "0.2.0",
      category: "活动",
      icon: "p-theatre",
      color: "rose",
      default: true,
      for: ["resident"],
      desk: true,
      cid: "bafkreitestcid0001",
      grants: { keys: { types: ["ev/event"] } },
      services: ["link", "geo"],
      optional: ["link", "geo"],
      types: [{ type: "ev/event", word: "活动", reach: "public", growth: "state" }],
      fills: ["garden", "events", "BAD_NAME", "garden"],
      hasTile: true,
    },
  ]);

  const id = appId("pol", "events");
  expect(shipped.catalogued.has(id)).toBe(true);
  expect(shipped.defaults.has(id)).toBe(true);
  expect(shipped.optional.get("bafkreitestcid0001")).toEqual(["link", "geo"]);
  expect(shipped.listings).toEqual([
    {
      id,
      cid: "bafkreitestcid0001",
      publisher: "pol",
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "0.2.0",
      notes: "",
      code: "",
      grants: { keys: { types: ["ev/event"] } },
      services: ["link", "geo"],
      category: "活动",
      icon: "p-theatre",
      color: "rose",
      for: ["resident"],
      desk: true,
      at: 0,
      types: [{ type: "ev/event", word: "活动", reach: "public", growth: "state" }],
      fills: ["events", "garden"],
      hasTile: true,
    },
  ]);
});
