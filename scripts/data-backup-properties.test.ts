import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { expect, test } from "vitest";
import { catalogFirst, push } from "./data-backup.ts";

const CATALOGS = ["catalog.sqlite", "host.sqlite"] as const;
const storeArb = fc
  .stringMatching(/^[a-z]{1,6}(\/[a-z0-9:]{1,6}){0,2}\.sqlite$/)
  .filter((path) => !CATALOGS.some((catalog) => catalog === path));

test("the databases are taken with the city-wide catalogs first and every other one after them in path order, whatever order they were listed in (fix febd751aa)", () => {
  fc.assert(
    fc.property(
      fc
        .uniqueArray(storeArb, { maxLength: 8 })
        .chain((stores) =>
          fc
            .subarray([...CATALOGS])
            .chain((catalogs) => fc.shuffledSubarray([...stores, ...catalogs], { minLength: stores.length + catalogs.length })),
        ),
      (listed) => {
        const catalogs = listed.filter((path) => CATALOGS.some((catalog) => catalog === path)).sort();
        const stores = listed.filter((path) => !catalogs.includes(path)).sort();
        const taken = catalogFirst(listed);
        expect(taken).toEqual([...catalogs, ...stores]);
        expect(catalogFirst(taken)).toEqual(taken);
        expect(catalogFirst([...listed].reverse())).toEqual(taken);
      },
    ),
    { numRuns: 200 },
  );
});

const userArb = fc.option(
  fc.stringMatching(/^[A-Za-z0-9._][A-Za-z0-9._-]{0,7}$/).map((user) => `${user}@`),
  { nil: "" },
);
const hostArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9.-]{0,11}$/);
const pathArb = fc.stringMatching(/^[A-Za-z0-9._/~+-]{0,16}$/);
const destinationArb = fc.tuple(userArb, hostArb, pathArb).map(([user, host, path]) => `${user}${host}:${path}`);
const strayArb = fc.constantFrom(" ", ";", "$", "`", "|", "&", "\n", "'", '"', "(", "=", "*", "\\", "\t");
const spoiledArb = fc
  .tuple(destinationArb, strayArb, fc.nat())
  .map(([to, stray, at]) => `${to.slice(0, at % (to.length + 1))}${stray}${to.slice(at % (to.length + 1))}`);

test("only a destination written [user@]host:path is handed to rsync, as its last argument; one with anything a shell or rsync reads as more is refused before rsync runs, and pushed.json says which (fix febd751aa)", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-data-backup-prop-"));
  try {
    fc.assert(
      fc.property(destinationArb, spoiledArb, (good, spoiled) => {
        const calls: string[][] = [];
        const ran = (args: string[]) => {
          calls.push(args);
          return { status: 0, stderr: "" };
        };
        expect(push(root, spoiled, ran)).toMatchObject({ to: spoiled, ok: false });
        expect(calls).toEqual([]);
        expect(JSON.parse(readFileSync(join(root, "pushed.json"), "utf8"))).toMatchObject({ to: spoiled, ok: false });
        expect(push(root, good, ran)).toMatchObject({ to: good, ok: true, error: null });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.at(-1)).toBe(good);
        expect(JSON.parse(readFileSync(join(root, "pushed.json"), "utf8"))).toMatchObject({ to: good, ok: true });
      }),
      { numRuns: 100 },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
