import { type AppContext, defineTable, type Grants, PAGE_SERVICES, s } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { describe, expect, it } from "vitest";

const Items = defineTable({
  type: "market/item",
  reach: "public",
  schema: s.object({
    title: s.string(),
    price: s.number(),
    tag: s.string(),
  }),
  indexes: {
    price: { field: "price", kind: "number" },
    tag: { field: "tag", kind: "string" },
  },
});

const Bookmarks = defineTable({
  type: "market/bookmark",
  reach: "self",
  schema: s.object({
    itemKey: s.string(),
    rank: s.number(),
  }),
  indexes: {
    rank: { field: "rank", kind: "number" },
  },
});

const UiPrefs = defineTable({
  type: "market/pref",
  reach: "device",
  schema: s.object({
    sort: s.string(),
  }),
});

const testApp = {
  name: "market-demo",
  inject: [...PAGE_SERVICES, "pod", "data"] as const,
  grants: {
    keys: { types: ["market/item"] },
    data: { read: ["market/bookmark", "market/pref"], write: ["market/bookmark", "market/pref"] },
  } satisfies Grants,
  apply(ctx: AppContext<(typeof PAGE_SERVICES)[number] | "pod" | "data">) {
    const midRange = Items.live(ctx.pod, {
      where: { index: "price", gte: 100, lte: 300 },
      order: "asc",
    });
    ctx.views.show("market-demo", {
      sources: { midRange },
      putItem: (key: string, body: { title: string; price: number; tag: string }) => Items.put(ctx.pod, { key, body }),
      removeItem: (key: string) => Items.remove(ctx.pod, { key }),
      queryRange: (min: number, max: number) => Items.query(ctx.pod, { where: { index: "price", gte: min, lte: max }, order: "asc" }),
      queryTagPrefix: (prefix: string) => Items.query(ctx.pod, { where: { index: "tag", prefix }, order: "asc" }),
      putBookmark: (key: string, rank: number) => Bookmarks.put(ctx.pod, { key, body: { itemKey: key, rank } }),
      removeBookmark: (key: string) => Bookmarks.remove(ctx.pod, { key }),
      listBookmarks: () => Bookmarks.query(ctx.pod, { where: { index: "rank", gte: 0 }, order: "asc" }),
      savePref: (sort: string) => UiPrefs.put(ctx.pod, { key: "ui", body: { sort } }),
      readPref: () => UiPrefs.get(ctx.pod, "ui"),
    });
  },
};

describe("defineTable + TestDevice ctx.pod", () => {
  it("supports typed range scans, live views, self CLSet resurrection, device tables, and clean disposal", async () => {
    const dev = start(testApp, { me: "did:zu:alice", city: "did:zu:city", offline: true });
    dev.seed("did:zu:bob", {
      type: "market/item",
      key: "b1",
      to: "did:zu:city",
      at: 1000,
      body: { title: "Lamp", price: 150, tag: "home/light" },
    });
    dev.seed("did:zu:bob", {
      type: "market/item",
      key: "b2",
      to: "did:zu:city",
      at: 1001,
      body: { title: "Sofa", price: 500, tag: "home/seat" },
    });

    const api = dev.model<{
      sources: { midRange: ReturnType<typeof Items.live> };
      putItem(key: string, body: { title: string; price: number; tag: string }): Promise<void>;
      removeItem(key: string): Promise<void>;
      queryRange(min: number, max: number): Promise<readonly { key: string; body: { title: string; price: number } }[]>;
      queryTagPrefix(prefix: string): Promise<readonly { key: string; body: { title: string } }[]>;
      putBookmark(key: string, rank: number): Promise<void>;
      removeBookmark(key: string): Promise<void>;
      listBookmarks(): Promise<readonly { key: string; body: { rank: number } }[]>;
      savePref(sort: string): Promise<void>;
      readPref(): Promise<{ body: { sort: string } } | undefined>;
    }>("market-demo");

    await dev.settle();
    expect(api.sources.midRange.getSnapshot().map((r) => r.body.title)).toEqual(["Lamp"]);

    await api.putItem("a1", { title: "Kettle", price: 220, tag: "kitchen/boil" });
    expect((await api.queryRange(100, 300)).map((r) => [r.body.title, r.body.price])).toEqual([
      ["Lamp", 150],
      ["Kettle", 220],
    ]);
    expect((await api.queryTagPrefix("home/")).map((r) => r.body.title)).toEqual(["Lamp", "Sofa"]);
    expect(api.sources.midRange.getSnapshot().map((r) => r.body.title)).toEqual(["Lamp", "Kettle"]);

    await api.removeItem("a1");
    expect(api.sources.midRange.getSnapshot().map((r) => r.body.title)).toEqual(["Lamp"]);

    // Self CLSet table
    await api.putBookmark("b2", 20);
    await api.putBookmark("b1", 10);
    expect((await api.listBookmarks()).map((b) => b.key)).toEqual(["b1", "b2"]);
    await api.removeBookmark("b1");
    expect((await api.listBookmarks()).map((b) => b.key)).toEqual(["b2"]);
    await api.putBookmark("b1", 5);
    expect((await api.listBookmarks()).map((b) => b.key)).toEqual(["b1", "b2"]);

    // Device table
    await api.savePref("price-asc");
    expect((await api.readPref())?.body).toEqual({ sort: "price-asc" });

    // Record query range bounds (`since`, `until`, `limit`, `from`) in TestDevice
    const bounded = await dev.ctx.store.query({ to: "did:zu:city", type: "market/item", since: 1001 });
    expect(bounded.map((r) => r.header.key)).toEqual(["b2"]);

    dev.dispose();
    expect(dev.activeUnits()).toBe(0);
  });
});
