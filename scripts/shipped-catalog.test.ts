import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readShippedCatalog } from "./shipped-catalog.ts";

const MARKET_ROOT = join(import.meta.dirname, "..", "market");

test("readShippedCatalog extracts deterministic manifests for every built-in market app", async () => {
  const expectedDirs = readdirSync(MARKET_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "dist" && entry.name !== "node_modules")
    .map((entry) => entry.name)
    .sort();

  const first = await readShippedCatalog();
  const second = await readShippedCatalog();

  expect(first.length).toBe(expectedDirs.length);
  expect(first).toEqual(second);

  for (const entry of first) {
    expect(entry.name).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
    expect(entry.title.length).toBeGreaterThan(0);
    expect(entry.summary.length).toBeGreaterThan(0);
    expect(entry.cid).toMatch(/^bafkrei[a-z2-7]+$/);
    expect(typeof entry.grants).toBe("object");
    expect(Array.isArray(entry.services)).toBe(true);
  }

  const events = first.find((entry) => entry.name === "events");
  expect(events?.default).toBe(true);
  expect(events?.types?.length).toBeGreaterThan(0);
  expect(events?.hasTile).toBe(true);
}, 30_000);
