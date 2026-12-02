import { appId, codeCid } from "@pol/contract/market";
import { afterEach, expect, test, vi } from "vitest";
import { readShipped } from "../src/catalog.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("readShipped builds listings directly from precompiled index.json without fetching .js bundles", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/market/index.json")) {
      return new Response(
        JSON.stringify([
          {
            name: "events",
            title: "活动",
            summary: "发布和参加城里的活动",
            version: "0.1.38",
            category: "活动",
            icon: "p-theatre",
            color: "rose",
            default: true,
            for: [],
            desk: true,
            cid: "bafkreievents",
            grants: { keys: { types: ["ev/event"] } },
            services: ["ai", "stt"],
            optional: ["stt"],
            types: [{ type: "ev/event", word: "活动", reach: "public", growth: "state" }],
            fills: ["curate"],
            hasTile: true,
          },
        ]),
        { status: 200 },
      );
    }
    return new Response("unexpected bundle fetch", { status: 500 });
  });

  const shipped = await readShipped("https://zuchiangmai.com/market/index.json");
  expect(calls).toEqual(["https://zuchiangmai.com/market/index.json"]);
  expect(shipped.defaults.has(appId("pol", "events"))).toBe(true);
  expect(shipped.optional?.get("bafkreievents")).toEqual(["stt"]);
  expect(shipped.listings).toEqual([
    {
      id: appId("pol", "events"),
      cid: "bafkreievents",
      publisher: "pol",
      name: "events",
      title: "活动",
      summary: "发布和参加城里的活动",
      version: "0.1.38",
      notes: "",
      code: "",
      codeUrl: "https://zuchiangmai.com/market/events.js",
      grants: { keys: { types: ["ev/event"] } },
      services: ["ai", "stt"],
      category: "活动",
      icon: "p-theatre",
      color: "rose",
      for: [],
      desk: true,
      at: 0,
      types: [{ type: "ev/event", word: "活动", reach: "public", growth: "state" }],
      fills: ["curate"],
      hasTile: true,
    },
  ]);
});

test("readShipped falls back to fetching <name>.js when index.json lacks precompiled metadata", async () => {
  const bundle = `(require) => ({ inject: ["views", "svc.llm"], grants: { data: { read: ["x/y"] } }, apply() {} })`;
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/market/index.json")) {
      return new Response(
        JSON.stringify([
          {
            name: "demo",
            title: "示例",
            summary: "测试",
            version: "0.1.0",
            category: "工具",
            icon: "a-sheet",
            color: "blue",
            default: false,
          },
        ]),
        { status: 200 },
      );
    }
    if (url.endsWith("/market/demo.js")) return new Response(bundle, { status: 200 });
    return new Response("", { status: 404 });
  });

  const shipped = await readShipped("https://zuchiangmai.com/market/index.json");
  expect(calls).toEqual(["https://zuchiangmai.com/market/index.json", "https://zuchiangmai.com/market/demo.js"]);
  expect(shipped.listings[0]).toMatchObject({
    id: appId("pol", "demo"),
    cid: codeCid(bundle),
    code: bundle,
    services: ["llm"],
    grants: { data: { read: ["x/y"] } },
  });
});

function indexWithFills(fills: unknown): () => void {
  return () =>
    vi.stubGlobal("fetch", async () =>
      Response.json([
        {
          name: "live",
          title: "现场",
          summary: "",
          version: "0.1.0",
          category: "活动",
          icon: "a-sheet",
          color: "blue",
          cid: "bafkreilive",
          grants: {},
          services: [],
          fills,
        },
      ]),
    );
}

test("a catalogue's fills keep only app short names, each once, in a stable order", async () => {
  indexWithFills(["events", "curate", "events", "events archive", "Events", "", "-x", 3, null, "curate"])();
  const shipped = await readShipped("https://zuchiangmai.com/market/index.json");
  expect(shipped.listings[0]?.fills).toEqual(["curate", "events"]);
});

test("a catalogue entry's fills are capped at 64 names, the same ones every time", async () => {
  const many = Array.from({ length: 20_000 }, (_, i) => `a${i}`);
  indexWithFills(many)();
  const first = (await readShipped("https://zuchiangmai.com/market/index.json")).listings[0]?.fills;
  indexWithFills([...many].reverse())();
  const again = (await readShipped("https://zuchiangmai.com/market/index.json")).listings[0]?.fills;
  expect(first).toHaveLength(64);
  expect(again).toEqual(first);
});

test("a catalogue entry whose fills hold no app short name, or are not a list, fills nothing", async () => {
  for (const fills of [["events archive", "EVENTS"], "events", { events: true }, undefined]) {
    indexWithFills(fills)();
    const shipped = await readShipped("https://zuchiangmai.com/market/index.json");
    expect(shipped.listings).toHaveLength(1);
    expect(shipped.listings[0]).not.toHaveProperty("fills");
  }
});

test("readShipped rejects on transient 5xx gateway errors instead of returning an empty catalog while preserving 404 as absent", async () => {
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL) => new Response("Bad Gateway", { status: 502 }));
  await expect(readShipped("https://zuchiangmai.com/market/index.json")).rejects.toThrow("502");

  vi.stubGlobal("fetch", async (_input: RequestInfo | URL) => new Response("Not Found", { status: 404 }));
  const absent = await readShipped("https://zuchiangmai.com/market/index.json");
  expect(absent).toEqual({ listings: [], defaults: new Set() });
  expect(absent.catalogued).toBeUndefined();
});
