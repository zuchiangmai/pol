import { join } from "node:path";
import { MARKET_SHARED, PLATFORM_SPECIFIERS } from "@pol/app-kit/platform";
import { expect, test } from "vitest";
import { evaluateBundle } from "../packages/boot/src/sandbox/compartment.ts";
import { buildApp, readBundleCommands } from "./build-market.ts";

test("pure dsh factory evaluates minified post-decrement expressions without SES HTML-comment rewriting", () => {
  const code = "(require) => { let t = 3, n = 0, steps = 0; for (; t-->n;) steps++; return { steps }; }";
  const exports = evaluateBundle("probe", code, { shared: MARKET_SHARED }) as { steps: number };
  expect(exports.steps).toBe(3);
});

test("PLATFORM_MODULES exposes @pol/zu, @pol/app-kit, @pol/contract/source, and @pol/view", () => {
  expect(PLATFORM_SPECIFIERS).toEqual(
    expect.arrayContaining(["@pol/zu", "@pol/app-kit", "@pol/contract/source", "@pol/view", "@pol/app-kit/ticket", "@pol/app-kit/tree"]),
  );
});

test("an app's minified code externalizes platform modules and evaluates via dsh factory with MARKET_SHARED", async () => {
  const built = await buildApp(join(import.meta.dirname, "..", "market", "bulletin"));
  expect(built.code.split("\n").filter((line) => /^\s{2,}\S/.test(line))).toEqual([]);
  expect(built.code).toMatch(/require\(["'`]@pol\/app-kit["'`]\)/);
  expect(built.code).not.toContain("pol.source");
  expect(() => evaluateBundle("bulletin", built.code, { shared: { "@pol/view": {} } })).toThrow(/may not import @pol\/app-kit/);
  const exports = evaluateBundle("bulletin", built.code, { shared: MARKET_SHARED }) as { name?: unknown };
  expect(exports.name).toBe("bulletin");
});

test("readBundleCommands extracts precompiled command descriptors from model.commands for index.json", () => {
  const bundle = `(require) => {
    const { cell, defineCommands, s } = require("@pol/app-kit");
    return {
      name: "demo",
      apply(ctx) {
        const commands = defineCommands({
          list: {
            doc: "List items.",
            effect: "read",
            args: s.object({ limit: s.optional(s.doc(s.int(), "Max items")) }),
            run: async () => ({ ok: true, data: { items: [] } }),
          },
          publish: {
            doc: "Publish item.",
            effect: "write",
            args: s.object({ title: s.text(80) }),
            confirm: true,
            run: async ({ title }) => ({ ok: true, data: { id: title } }),
          },
        });
        ctx.provide("model.demo", { sources: { ready: cell(true) }, commands });
      },
    };
  }`;
  expect(readBundleCommands(bundle)).toEqual({
    list: {
      doc: "List items.",
      effect: "read",
      args: { type: "map", fields: { limit: { type: "integer", doc: "Max items" } } },
    },
    publish: {
      doc: "Publish item.",
      effect: "write",
      args: { type: "map", fields: { title: { type: "string" } }, req: ["title"] },
      confirm: true,
    },
  });
});
