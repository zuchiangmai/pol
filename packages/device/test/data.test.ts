import { boot, type Layer, type Profile } from "@pol/boot";
import { guarded } from "@pol/boot/sandbox";
import { encode } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { DataService } from "../src/data.ts";
import { deviceModules } from "../src/index.ts";
import { FakeIndexedDb } from "./fake-idb.ts";

const seen: Record<string, unknown> = {};

function app(name: string, type: string, value: number) {
  return async () =>
    guarded(
      {
        inject: ["data"],
        async apply(ctx: Context) {
          await ctx.data.write(type, name, { value });
          seen[name] = await ctx.data.read(type);
        },
      },
      name,
    );
}

const grant = { read: ["health.heart"], write: ["health.heart"] };
const profile: Profile = {
  name: "test-device",
  kind: "device",
  layers: [
    {
      source: "test",
      patches: [
        { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal" } } },
        { op: "insert", row: { id: "notes", name: "@test/notes", intercept: { data: grant } } },
        {
          op: "insert",
          row: {
            id: "health",
            name: "group",
            group: true,
            isolate: { data: "health" },
            config: [
              { id: "data-health", name: "@pol/device/data", config: { space: "health" } },
              { id: "heart", name: "@test/heart", intercept: { data: grant } },
            ],
          },
        },
      ],
    } satisfies Layer,
  ],
};

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
});

test("the health group's apps reach only the health space, the others only theirs, and both are sealed", async () => {
  const running = await boot(profile, [], {
    modules: { ...deviceModules, "@test/notes": app("notes", "health.heart", 1), "@test/heart": app("heart", "health.heart", 72) },
  });
  stop = running.dispose;
  await running.loader.await();
  expect(seen.heart).toEqual([{ key: "heart", value: { value: 72 } }]);
  expect(seen.notes).toEqual([{ key: "notes", value: { value: 1 } }]);

  const health = running.loader.store["data-health"]?.innerFiber?.ctx.get("data");
  expect(health?.space).toBe("health");
  const sealed = health?.sealed() ?? [];
  expect(sealed.map((s) => s.key)).toEqual(["heart"]);
  const kept = Buffer.from(sealed[0]?.ciphertext ?? new Uint8Array());
  expect(kept.includes(Buffer.from(encode({ value: 72 })))).toBe(false);
});

test("a type the app may not read looks empty, as in HealthKit", async () => {
  const running = await boot(
    {
      ...profile,
      layers: [
        ...profile.layers,
        { source: "less", patches: [{ op: "intercept", id: "heart", intercept: { data: { write: ["health.heart"] } } }] },
      ],
    },
    [],
    {
      modules: { ...deviceModules, "@test/notes": app("notes", "health.heart", 1), "@test/heart": app("heart", "health.heart", 72) },
    },
  );
  stop = running.dispose;
  await running.loader.await();
  expect(seen.heart).toEqual([]);
});

test("encrypted app settings with city-like keys remain independently readable and removable in each city", async () => {
  const root = new Context();
  try {
    const places = { own: "did:zu:home", shown: "did:zu:home" };
    root.provide("places", places);
    await root.use(DataService, { space: "personal", keep: "memory", name: "pol-data" });
    let appCtx!: Context;
    await root.intercept("data", { read: ["notes/item"], write: ["notes/item"] }).use(
      guarded(
        {
          inject: ["data"],
          apply(ctx: Context) {
            appCtx = ctx;
          },
        },
        "@app/notes",
      ),
    );
    const type = "notes/item";
    const key = "@city:did:zu:away:draft";
    await appCtx.data.write(type, key, { text: "home" });
    places.shown = "did:zu:away";
    expect(await appCtx.data.read(type)).toEqual([]);
    await appCtx.data.write(type, "draft", { text: "away" });
    places.shown = places.own;
    expect(await appCtx.data.read(type)).toEqual([{ key, value: { text: "home" } }]);
    await appCtx.data.remove(type, key);
    expect(await appCtx.data.read(type)).toEqual([]);
    places.shown = "did:zu:away";
    expect(await appCtx.data.read(type)).toEqual([{ key: "draft", value: { text: "away" } }]);
  } finally {
    await root.fiber.dispose();
  }
});

test("DataService opens IndexedDB lazily on first operation rather than during boot", async () => {
  const fakeIdb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", fakeIdb);
  const root = new Context();
  try {
    await root.use(DataService, { space: "personal", keep: "indexeddb", name: "pol-data" });
    expect(fakeIdb.opened).toEqual([]);

    let appCtx!: Context;
    await root.intercept("data", { read: ["notes/item"], write: ["notes/item"] }).use(
      guarded(
        {
          inject: ["data"],
          apply(ctx: Context) {
            appCtx = ctx;
          },
        },
        "notes",
      ),
    );
    expect(fakeIdb.opened).toEqual([]);

    await appCtx.data.write("notes/item", "first", { text: "lazy" });
    expect(fakeIdb.opened).toEqual([{ name: "pol-data:personal", version: 1 }]);
    expect(await appCtx.data.read("notes/item")).toEqual([{ key: "first", value: { text: "lazy" } }]);
  } finally {
    await root.fiber.dispose();
    vi.unstubAllGlobals();
  }
});
