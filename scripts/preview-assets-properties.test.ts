import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { expect, test } from "vitest";
import { carryAssets } from "./preview-assets.ts";

const DAY = 86400 * 1000;
const NOW = Date.UTC(2026, 11, 2);
const NAMES = ["a.js", "b.js", "c.css", "d.wasm"] as const;

interface Stored {
  readonly listed: boolean;
  readonly plain: number | undefined;
  readonly gz: number | undefined;
}

const ageArb = fc.option(fc.constantFrom(0, 1, 6, 8, 14), { nil: undefined });
const storedArb: fc.Arbitrary<Stored> = fc.record({ listed: fc.boolean(), plain: ageArb, gz: ageArb });
const siteArb = fc.tuple(storedArb, storedArb, storedArb, storedArb);

function write(site: string, tag: string, stored: readonly Stored[]): Map<string, number> {
  const ages = new Map<string, number>();
  mkdirSync(join(site, "assets"), { recursive: true });
  const listed = NAMES.filter((_, i) => stored[i]?.listed).map((name) => `/assets/${name}`);
  writeFileSync(join(site, "precache.json"), JSON.stringify(listed));
  NAMES.forEach((name, i) => {
    for (const [file, age] of [
      [name, stored[i]?.plain],
      [`${name}.gz`, stored[i]?.gz],
    ] as const) {
      if (age === undefined) continue;
      const path = join(site, "assets", file);
      writeFileSync(path, `${tag}:${file}`);
      const built = new Date(NOW - age * DAY);
      utimesSync(path, built, built);
      ages.set(file, age);
    }
  });
  return ages;
}

const builtIn = (stored: readonly Stored[], file: string): boolean =>
  NAMES.some((name, i) => stored[i]?.listed === true && (file === name || file === `${name}.gz`));

test("carrying a release's assets keeps every file either build lists with its .gz sibling whatever its age, drops only unlisted files older than seven days, and links each carried file to the one it came from (fix e90a88a95)", () => {
  fc.assert(
    fc.property(siteArb, siteArb, (previous, target) => {
      const root = mkdtempSync(join(tmpdir(), "pol-preview-assets-prop-"));
      try {
        const from = join(root, "from");
        const to = join(root, "to");
        const fromAges = write(from, "from", previous);
        const toAges = write(to, "to", target);
        carryAssets(from, to, NOW);

        const young = (age: number | undefined): boolean => age !== undefined && age < 7;
        const want = new Map<string, "to" | "from">();
        for (const [file, age] of toAges) if (builtIn(target, file) || builtIn(previous, file) || young(age)) want.set(file, "to");
        for (const [file, age] of fromAges) if (!want.has(file) && (builtIn(previous, file) || young(age))) want.set(file, "from");

        expect(readdirSync(join(to, "assets")).sort()).toEqual([...want.keys()].sort());
        for (const [file, origin] of want) {
          const kept = join(to, "assets", file);
          expect(readFileSync(kept, "utf8")).toBe(`${origin}:${file}`);
          if (origin === "to") continue;
          const source = statSync(join(from, "assets", file));
          expect(statSync(kept).ino).toBe(source.ino);
          expect(statSync(kept).mtimeMs).toBe(source.mtimeMs);
        }
        for (const file of fromAges.keys()) expect(existsSync(join(from, "assets", file))).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
    { numRuns: 60 },
  );
});
