// What CI on main may skip (scripts/ci-verified.ts): only a commit whose files are exactly those of a pull request
// head that passed Verify. On 2026-11-26 a pull request was merged three commits behind main, each side green, and
// together they broke a gate added the same day: that commit must still be verified in full.
import { expect, test } from "vitest";
import { type Asked, verifiedOnPull } from "./ci-verified.ts";

const MERGE = "a".repeat(40);
const HEAD = "b".repeat(40);

function asked(over: Partial<Asked> & { trees?: Record<string, string> } = {}): Asked {
  const trees = over.trees ?? { [MERGE]: "tree-1", [HEAD]: "tree-1" };
  return {
    pulls: async () => [{ number: 51, head: HEAD }],
    passed: async () => true,
    tree: (commit) => trees[commit],
    ...over,
  };
}

test("a squash merge of a head that was up to date and passed: the same files, not verified again", async () => {
  expect(await verifiedOnPull(MERGE, asked())).toBe(51);
});

test("merged while behind main: the files differ from the head's, so it is verified", async () => {
  expect(await verifiedOnPull(MERGE, asked({ trees: { [MERGE]: "tree-2", [HEAD]: "tree-1" } }))).toBeUndefined();
});

test("the head never passed Verify (merged with CI still running, or red): verified", async () => {
  expect(await verifiedOnPull(MERGE, asked({ passed: async () => false }))).toBeUndefined();
});

test("pushed straight to main, with no pull request: verified", async () => {
  expect(await verifiedOnPull(MERGE, asked({ pulls: async () => [] }))).toBeUndefined();
});

test("a commit or a head that cannot be read: verified", async () => {
  expect(await verifiedOnPull(MERGE, asked({ trees: { [HEAD]: "tree-1" } }))).toBeUndefined();
  expect(await verifiedOnPull(MERGE, asked({ trees: { [MERGE]: "tree-1" } }))).toBeUndefined();
});

test("of several pull requests GitHub names for the commit, one verified head with the same files is enough", async () => {
  const other = "c".repeat(40);
  const several = asked({
    pulls: async () => [
      { number: 7, head: other },
      { number: 51, head: HEAD },
    ],
    trees: { [MERGE]: "tree-1", [other]: "tree-9", [HEAD]: "tree-1" },
  });
  expect(await verifiedOnPull(MERGE, several)).toBe(51);
});

test("the head is not asked about when its files are not the commit's", async () => {
  let asks = 0;
  const counting = asked({
    trees: { [MERGE]: "tree-2", [HEAD]: "tree-1" },
    passed: async () => {
      asks++;
      return true;
    },
  });
  await verifiedOnPull(MERGE, counting);
  expect(asks).toBe(0);
});
