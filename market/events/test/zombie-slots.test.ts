import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const MARKET = join(import.meta.dirname, "../..");
const CLIENT = join(MARKET, "events/src/client");

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

function declared(): string[] {
  const index = readFileSync(join(CLIENT, "index.ts"), "utf8");
  const block = index.slice(index.indexOf("const PLACES = {"), index.indexOf("};", index.indexOf("const PLACES = {")));
  return [...block.matchAll(/"(events\.[a-z]+)":/g)].map((m) => m[1] ?? "");
}

function contributed(): Set<string> {
  const apps = readdirSync(MARKET).filter(
    (name) => name !== "events" && statSync(join(MARKET, name, "src"), { throwIfNoEntry: false })?.isDirectory(),
  );
  const names = new Set<string>();
  for (const app of apps)
    for (const file of sourcesUnder(join(MARKET, app, "src"))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?:name:\s*|\[\s*)"(events\.[a-z]+)"/g)) names.add(m[1] ?? "");
    }
  return names;
}

function rendered(): Set<string> {
  const names = new Set<string>();
  for (const file of sourcesUnder(CLIENT))
    for (const m of readFileSync(file, "utf8").matchAll(/"(events\.[a-z]+)"/g)) if (!file.endsWith("index.ts")) names.add(m[1] ?? "");
  return names;
}

describe("events places", () => {
  test("every place events declares has at least one app that fills it", () => {
    const filled = contributed();
    expect(declared().filter((name) => !filled.has(name))).toEqual([]);
  });

  test("every place events declares is drawn somewhere on its pages", () => {
    const drawn = rendered();
    expect(declared().filter((name) => !drawn.has(name))).toEqual([]);
  });

  test("the old places are gone from the declarations and the pages", () => {
    const old = ["events.live", "events.says", "events.materials", "events.poap", "events.record", "events.curate"];
    const drawn = rendered();
    expect(declared().filter((name) => old.includes(name))).toEqual([]);
    expect(old.filter((name) => drawn.has(name))).toEqual([]);
  });
});
