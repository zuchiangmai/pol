import fc from "fast-check";
import { expect, test } from "vitest";
import type { Corpus, Kept } from "../src/corpus.ts";
import { type Prepared, shownPrepared } from "../src/prepared.ts";

const hex = (n: number): string => n.toString(16).padStart(64, "0");
const OWNERS = [hex(0xa1), hex(0xa2), hex(0xa3)] as const;
const VERSIONS = [1, 2, 3, 4, 5, 6].map(hex);

interface Tree {
  readonly id: string;
  readonly author: string | null;
  readonly plot: string | undefined;
  readonly arrived: boolean;
  readonly at: number;
}

const treeArb = (id: string): fc.Arbitrary<Tree> =>
  fc.record({
    id: fc.constant(id),
    author: fc.constantFrom(...OWNERS, null),
    plot: fc.constantFrom("", "", undefined, "notes"),
    arrived: fc.boolean(),
    at: fc.nat({ max: 20 }),
  });
const treesArb = fc.subarray(VERSIONS).chain((ids) => fc.tuple(...ids.map(treeArb)));
const gardensArb = fc.subarray([...OWNERS]).chain((owners) =>
  fc.tuple(
    ...owners.map((owner) =>
      fc.record({
        owner: fc.constant(owner),
        title: fc.constant("A garden"),
        site: fc.constant({}),
        revision: fc.constant(hex(0xff)),
        baseline: fc.subarray(VERSIONS),
        at: fc.nat({ max: 20 }),
      }),
    ),
  ),
);

function corpusOf(trees: readonly Tree[]): Corpus {
  const records = new Map<string, Kept>();
  for (const tree of trees) {
    const body = { ...(tree.plot === undefined ? {} : { plot: tree.plot }), files: { arrived: tree.arrived } };
    records.set(tree.id, {
      id: tree.id,
      raw: "",
      rec: { e: { v: 3, type: "site/tree", by: tree.author, key: "", deps: [], links: [], body, at: tree.at } },
      author: tree.author,
      ownKey: true,
      tags: [],
    });
  }
  return { records, refused: [] };
}

const arrived = (_owner: string, files: unknown): boolean =>
  files !== null && typeof files === "object" && "arrived" in files && files.arrived === true;

test("a prepared garden is shown unless its person published a complete root version of their own beyond its baseline: a version whose files never arrived, a plot's version or one with no author never hides it (fix e7bd709e7)", () => {
  fc.assert(
    fc.property(gardensArb, treesArb, (gardens: readonly Prepared[], trees) => {
      const { shown, ownFirst } = shownPrepared(gardens, corpusOf(trees), arrived);
      for (const garden of gardens) {
        const beyond = trees.some(
          (tree) => tree.author === garden.owner && !tree.plot && tree.arrived && !garden.baseline.includes(tree.id),
        );
        expect(shown.get(garden.owner)).toBe(beyond ? undefined : garden);
        expect(ownFirst.includes(garden.owner)).toBe(beyond);
      }
      expect(shown.size + ownFirst.length).toBe(gardens.length);
      expect(ownFirst).toEqual([...ownFirst].sort());

      const settled = shownPrepared(gardens, corpusOf(trees.filter((tree) => tree.arrived)), arrived);
      expect([...settled.shown.keys()]).toEqual([...shown.keys()]);
      expect(settled.ownFirst).toEqual(ownFirst);
      const every = shownPrepared(gardens, corpusOf(trees));
      for (const owner of ownFirst) expect(every.ownFirst).toContain(owner);
    }),
    { numRuns: 200 },
  );
});
