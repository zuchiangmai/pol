import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readClientFills } from "./build-market.ts";

const MARKET = join(import.meta.dirname, "..", "market");

async function appsWithClient(): Promise<{ readonly app: string; readonly src: string }[]> {
  const dirs = (await readdir(MARKET, { withFileTypes: true })).filter(
    (e) => e.isDirectory() && e.name !== "dist" && e.name !== "node_modules",
  );
  const out: { app: string; src: string }[] = [];
  for (const dir of dirs) {
    const src = await readFile(join(MARKET, dir.name, "src", "client", "index.ts"), "utf8").catch(() => "");
    if (src) out.push({ app: dir.name, src });
  }
  return out;
}

test("an app's fills name every other app whose places its client fills, written one by one or from a table", async () => {
  const all = await appsWithClient();
  const names = new Set(all.map((a) => a.app));
  const missing: string[] = [];
  for (const { app, src } of all) {
    const fills = new Set(await readClientFills(join(MARKET, app)));
    for (const match of src.matchAll(/["']([a-z0-9-]+)\.[a-z0-9-]+["']/g)) {
      const owner = match[1] ?? "";
      if (owner !== app && names.has(owner) && !fills.has(owner)) missing.push(`${app} -> ${owner}`);
    }
  }
  expect([...new Set(missing)]).toEqual([]);
});

test("the apps that fill the events pages from a table of places are woken with events", async () => {
  expect(await readClientFills(join(MARKET, "archive"))).toContain("events");
  expect(await readClientFills(join(MARKET, "live"))).toEqual(["curate", "events"]);
});
