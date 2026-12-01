import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "../../..");
const CSS = readFileSync(join(ROOT, "market/events/src/client/events.css"), "utf8");

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist" || name === "test") return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

function classesOf(css: string): Set<string> {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\([^)]*\)/g, "");
  return new Set([...bare.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((m) => m[1] ?? "").filter((name) => !/^\d/.test(name)));
}

test("every class events.css styles is still drawn by some page", () => {
  const text = ["market", "packages"]
    .flatMap((top) => sourcesUnder(join(ROOT, top)))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  const dead = [...classesOf(CSS)].filter((name) => !new RegExp(`(?<![\\w-])${name.replaceAll("-", "\\-")}(?![\\w-])`).test(text));
  expect(dead).toEqual([]);
});

function cssUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist") return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssUnder(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

test("every variable events.css reads is set somewhere: here, by the shell and theme, or inline by events", () => {
  const shell = cssUnder(join(ROOT, "packages/client")).map((file) => readFileSync(file, "utf8"));
  const inline = sourcesUnder(join(ROOT, "market/events/src")).map((file) => readFileSync(file, "utf8"));
  const set = new Set(
    [...[CSS, ...shell].join("\n").matchAll(/(--[\w-]+)\s*:/g), ...inline.join("\n").matchAll(/"(--[\w-]+)"/g)].map((m) => m[1]),
  );
  const read = [...CSS.matchAll(/var\((--[\w-]+)\s*\)/g)].map((m) => m[1] ?? "");
  expect([...new Set(read.filter((name) => !set.has(name)))]).toEqual([]);
});

test("a slot whose contributor crashed counts as empty: no hide rule takes the error cell for content", () => {
  expect(CSS).not.toMatch(/\[data-slot\] > \*/);
  expect(CSS.match(/\[data-slot\] > :not\(\[data-slot-error\]\)/g)?.length).toBeGreaterThanOrEqual(8);
});
