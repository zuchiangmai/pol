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
