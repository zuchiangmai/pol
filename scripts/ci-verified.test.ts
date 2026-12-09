import { deflateRawSync } from "node:zlib";
import { expect, test } from "vitest";
import { type Asked, extractZipEntry, parseVerifiedManifest, verifiedOnPull } from "./ci-verified.ts";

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

test("the merge of a head that was up to date and passed: the same files, not verified again", async () => {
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

test("merged while behind main: matches when a passing PR run verified the exact merged tree", async () => {
  const mergeTree = "d".repeat(40);
  const headTree = "e".repeat(40);
  const res = await verifiedOnPull(
    MERGE,
    asked({
      trees: { [MERGE]: mergeTree, [HEAD]: headTree },
      verifiedManifests: async (head) => (head === HEAD ? [{ head: HEAD, tree: mergeTree }] : []),
    }),
  );
  expect(res).toBe(51);
});

test("merged while behind main: rejects manifests whose head or tree does not match", async () => {
  const mergeTree = "d".repeat(40);
  const headTree = "e".repeat(40);
  const otherHead = "f".repeat(40);
  const res = await verifiedOnPull(
    MERGE,
    asked({
      trees: { [MERGE]: mergeTree, [HEAD]: headTree },
      verifiedManifests: async () => [
        { head: otherHead, tree: mergeTree },
        { head: HEAD, tree: headTree },
      ],
    }),
  );
  expect(res).toBeUndefined();
});

function makeZip(name: string, body: Buffer, method: 0 | 8): Buffer {
  const nameBuf = Buffer.from(name, "utf8");
  const data = method === 8 ? deflateRawSync(body) : body;
  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(data.length, 18);
  lfh.writeUInt32LE(body.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lfh, 30);

  const cd = Buffer.alloc(46 + nameBuf.length);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt32LE(body.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  nameBuf.copy(cd, 46);

  const cdOffset = lfh.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([lfh, data, cd, eocd]);
}

test("extractZipEntry reads stored and deflated entries and parseVerifiedManifest validates SHAs", () => {
  const payload = JSON.stringify({ version: 1, head: HEAD, tree: MERGE, files: {} });
  const storedZip = makeZip("test-digests.json", Buffer.from(payload), 0);
  const deflatedZip = makeZip("test-digests.json", Buffer.from(payload), 8);

  expect(extractZipEntry(storedZip, "test-digests.json")?.toString("utf8")).toBe(payload);
  expect(extractZipEntry(deflatedZip, "test-digests.json")?.toString("utf8")).toBe(payload);
  expect(extractZipEntry(deflatedZip, "other.json")).toBeUndefined();

  expect(parseVerifiedManifest(payload)).toEqual({ head: HEAD, tree: MERGE });
  expect(parseVerifiedManifest(JSON.stringify({ version: 1, head: "short", tree: MERGE }))).toBeUndefined();
  expect(parseVerifiedManifest("not-json")).toBeUndefined();
});
