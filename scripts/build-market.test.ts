import { join } from "node:path";
import "ses";
import { MARKET_SHARED } from "@pol/contract/market";
import { expect, test } from "vitest";
import { evaluateBundle } from "../packages/boot/src/sandbox/compartment.ts";
import { buildApp, evadeHtmlComments } from "./build-market.ts";

test("an HTML-like comment the minifier made of code is spaced out, and the code means what it did", () => {
  const code = "(() => { let t = 3, n = 0, steps = 0; for (; t-->n;) steps++; return steps; })";
  const spaced = evadeHtmlComments("probe", code);
  expect(spaced).toBe("(() => { let t = 3, n = 0, steps = 0; for (; t-- >n;) steps++; return steps; })");
  expect(() => new Compartment().evaluate(code)).toThrow(/HTML comment/);
  expect((new Compartment().evaluate(spaced) as () => unknown)()).toBe(3);
});

test("one inside a string, a template or a regular expression stops the build: spaced, it would say something else", () => {
  expect(() => evadeHtmlComments("probe", 'const end = "-->";')).toThrow(/in a literal/);
  expect(() => evadeHtmlComments("probe", "const close = /-->/;")).toThrow(/in a literal/);
  expect(() => evadeHtmlComments("probe", "const t = `a --> b`;")).toThrow(/in a literal/);
  expect(() => evadeHtmlComments("probe", "const open = a <!--b;")).toThrow(/<!--/);
});

test("an app's minified code externalizes @pol/contract/source and evaluates in a compartment with MARKET_SHARED", async () => {
  const built = await buildApp(join(import.meta.dirname, "..", "market", "bulletin"));
  expect(built.code).not.toMatch(/<!--|-->/);
  expect(built.code.split("\n").filter((line) => /^\s{2,}\S/.test(line))).toEqual([]);
  expect(built.code.match(/require\(["'`]@pol\/contract\/source["'`]\)/g)).toHaveLength(1);
  expect(built.code).not.toContain("pol.source");
  expect(() => evaluateBundle("bulletin", built.code, { shared: { "@pol/view": {} } })).toThrow(/may not import @pol\/contract\/source/);
  const exports = evaluateBundle("bulletin", built.code, { shared: MARKET_SHARED }) as { name?: unknown };
  expect(exports.name).toBe("bulletin");
});
