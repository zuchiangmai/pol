// The workshop apps' code is minified (build-market.ts), and SES refuses code with an HTML-like comment in it: on
// 2026-11-27 every minified app stopped at @noble's `t-- > n`, which the minifier writes `t-->n`.

import { join } from "node:path";
import "ses";
import { expect, test } from "vitest";
import { evaluateBundle } from "../packages/boot/src/sandbox/compartment.ts";
import { buildApp, evadeHtmlComments } from "./build-market.ts";

test("an HTML-like comment the minifier made of code is spaced out, and the code means what it did", () => {
  const code = "(() => { let t = 3, n = 0, steps = 0; for (; t-->n;) steps++; return steps; })";
  const spaced = evadeHtmlComments("probe", code);
  expect(spaced).toBe("(() => { let t = 3, n = 0, steps = 0; for (; t-- >n;) steps++; return steps; })");
  // A compartment evaluates a script, as the device runs an app: three steps down to n.
  expect(() => new Compartment().evaluate(code)).toThrow(/HTML comment/);
  expect((new Compartment().evaluate(spaced) as () => unknown)()).toBe(3);
});

test("one inside a string, a template or a regular expression stops the build: spaced, it would say something else", () => {
  expect(() => evadeHtmlComments("probe", 'const end = "-->";')).toThrow(/in a literal/);
  expect(() => evadeHtmlComments("probe", "const close = /-->/;")).toThrow(/in a literal/);
  expect(() => evadeHtmlComments("probe", "const t = `a --> b`;")).toThrow(/in a literal/);
  expect(() => evadeHtmlComments("probe", "const open = a <!--b;")).toThrow(/<!--/);
});

test("an app's minified code is evaluated in a compartment and its manifest read from it", async () => {
  const built = await buildApp(join(import.meta.dirname, "..", "market", "bulletin"));
  expect(built.code).not.toMatch(/<!--|-->/);
  // Minified: no line of the bundle's own code is indented.
  expect(built.code.split("\n").filter((line) => /^\s{2,}\S/.test(line))).toEqual([]);
  const exports = evaluateBundle("bulletin", built.code, { shared: { "@pol/view": {} } }) as { name?: unknown };
  expect(exports.name).toBe("bulletin");
});
