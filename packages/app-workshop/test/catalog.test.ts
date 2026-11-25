// Precompiled `/market/index.json` reading: when bundle metadata (`cid`, `grants`, `services`, `optional`, `types`,
// `fills`, `hasTile`) is present in `index.json`, `readShipped` builds listings without fetching any `<name>.js`
// bundle; when `cid` is absent, it falls back to fetching `<name>.js` and reading `manifestOf`.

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
