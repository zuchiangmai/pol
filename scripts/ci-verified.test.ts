import { deflateRawSync } from "node:zlib";
import { expect, test } from "vitest";
import {
  type Asked,
  CHECK,
  createGithubAsked,
  extractZipEntry,
  type GithubClient,
  parseVerifiedManifest,
  verifiedOnPull,
  WORKFLOW_FILE,
} from "./ci-verified.ts";

const MERGE = "a".repeat(40);
const HEAD = "b".repeat(40);
const TREE_1 = "1".repeat(40);
const TREE_2 = "2".repeat(40);

function asked(over: Partial<Asked> & { trees?: Record<string, string> } = {}): Asked {
  const trees = over.trees ?? { [MERGE]: TREE_1 };
  return {
    pulls: async () => [{ number: 51, head: HEAD }],
    tree: (commit) => trees[commit],
    verifiedManifests: async (head) => (head === HEAD ? [{ head: HEAD, tree: TREE_1, runId: 9001 }] : []),
    ...over,
  };
}

function makeZip(entries: readonly { readonly name: string; readonly body: Buffer; readonly method: 0 | 8 }[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const data = entry.method === 8 ? deflateRawSync(entry.body) : entry.body;
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(entry.method, 8);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(entry.body.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(entry.method, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(entry.body.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(lfh, data);
    cdParts.push(cd);
    offset += lfh.length + data.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test("the merge of a PR whose CI manifest matches the commit tree is verified with its run id", async () => {
  expect(await verifiedOnPull(MERGE, asked())).toEqual({ pull: 51, runId: 9001 });
});

test("merged while behind main: rejects when verified manifest tree differs from commit tree", async () => {
  expect(await verifiedOnPull(MERGE, asked({ trees: { [MERGE]: TREE_2 } }))).toBeUndefined();
});

test("the head never passed CI Verify: verified=false", async () => {
  expect(await verifiedOnPull(MERGE, asked({ verifiedManifests: async () => [] }))).toBeUndefined();
});

test("pushed straight to main, with no pull request: verified=false", async () => {
  expect(await verifiedOnPull(MERGE, asked({ pulls: async () => [] }))).toBeUndefined();
});

test("a commit whose tree cannot be read: verified=false", async () => {
  expect(await verifiedOnPull(MERGE, asked({ trees: {} }))).toBeUndefined();
});

test("of several pull requests GitHub names for the commit, one verified manifest matching the tree is enough", async () => {
  const other = "c".repeat(40);
  const several = asked({
    pulls: async () => [
      { number: 7, head: other },
      { number: 51, head: HEAD },
    ],
    verifiedManifests: async (head) =>
      head === HEAD ? [{ head: HEAD, tree: TREE_1, runId: 4242 }] : [{ head: other, tree: TREE_2, runId: 1111 }],
  });
  expect(await verifiedOnPull(MERGE, several)).toEqual({ pull: 51, runId: 4242 });
});

test("rejects manifests whose head or tree does not match", async () => {
  const otherHead = "f".repeat(40);
  const res = await verifiedOnPull(
    MERGE,
    asked({
      trees: { [MERGE]: TREE_1 },
      verifiedManifests: async () => [
        { head: otherHead, tree: TREE_1, runId: 1 },
        { head: HEAD, tree: TREE_2, runId: 2 },
      ],
    }),
  );
  expect(res).toBeUndefined();
});

test("extractZipEntry reads single and multi-entry stored/deflated zips and parseVerifiedManifest validates SHAs", () => {
  const payload = JSON.stringify({ version: 1, head: HEAD, tree: MERGE, files: {} });
  const storedZip = makeZip([{ name: "test-digests.json", body: Buffer.from(payload), method: 0 }]);
  const multiDeflatedZip = makeZip([
    { name: "shard-plan.json", body: Buffer.from('{"version":2,"shards":[]}'), method: 8 },
    { name: "test-digests.json", body: Buffer.from(payload), method: 8 },
  ]);

  expect(extractZipEntry(storedZip, "test-digests.json")?.toString("utf8")).toBe(payload);
  expect(extractZipEntry(multiDeflatedZip, "test-digests.json")?.toString("utf8")).toBe(payload);
  expect(extractZipEntry(multiDeflatedZip, "other.json")).toBeUndefined();

  expect(parseVerifiedManifest(payload)).toEqual({ head: HEAD, tree: MERGE });
  expect(parseVerifiedManifest(JSON.stringify({ version: 1, head: "short", tree: MERGE }))).toBeUndefined();
  expect(parseVerifiedManifest("not-json")).toBeUndefined();
});

test("createGithubAsked resolves tree via REST API with local git fallback", async () => {
  let gitCalls = 0;
  const apiClient: GithubClient = {
    async getJson<T>(path: string) {
      if (path === `/commits/${MERGE}`) return { commit: { tree: { sha: TREE_1 } } } as T;
      throw new Error(`unexpected GET ${path}`);
    },
    async downloadArtifactZip() {
      return undefined;
    },
    gitTree() {
      gitCalls++;
      return TREE_2;
    },
  };
  const fromApi = createGithubAsked(apiClient);
  expect(await fromApi.tree(MERGE)).toBe(TREE_1);
  expect(gitCalls).toBe(0);

  const fallbackClient: GithubClient = {
    async getJson() {
      throw new Error("offline");
    },
    async downloadArtifactZip() {
      return undefined;
    },
    gitTree() {
      gitCalls++;
      return TREE_2;
    },
  };
  const fromGit = createGithubAsked(fallbackClient);
  expect(await fromGit.tree(MERGE)).toBe(TREE_2);
  expect(gitCalls).toBe(1);
});

test("createGithubAsked rejects foreign workflows and non-pull_request Verify runs, and reads both pol-test-plan and legacy pol-test-digests", async () => {
  const manifestPayload = JSON.stringify({ version: 1, head: HEAD, tree: TREE_1, files: {} });
  const planZip = makeZip([
    { name: "shard-plan.json", body: Buffer.from('{"version":2,"shards":[]}'), method: 8 },
    { name: "test-digests.json", body: Buffer.from(manifestPayload), method: 8 },
  ]);
  const legacyZip = makeZip([{ name: "test-digests.json", body: Buffer.from(manifestPayload), method: 8 }]);

  const foreignOnlyClient: GithubClient = {
    async getJson<T>(path: string) {
      if (path === `/commits/${MERGE}`) return { commit: { tree: { sha: TREE_1 } } } as T;
      if (path === `/commits/${MERGE}/pulls`) {
        return [{ number: 51, merged_at: "2026-01-01T00:00:00Z", merge_commit_sha: MERGE, head: { sha: HEAD } }] as T;
      }
      if (path.startsWith("/actions/workflows/ci.yml/runs")) {
        return {
          workflow_runs: [
            {
              id: 101,
              head_sha: HEAD,
              event: "pull_request",
              status: "completed",
              conclusion: "success",
              path: ".github/workflows/other.yml",
              check_suite_id: 501,
            },
            {
              id: 102,
              head_sha: HEAD,
              event: "workflow_dispatch",
              status: "completed",
              conclusion: "success",
              path: WORKFLOW_FILE,
              check_suite_id: 502,
            },
            {
              id: 103,
              head_sha: HEAD,
              event: "pull_request",
              status: "completed",
              conclusion: "success",
              path: WORKFLOW_FILE,
            },
            {
              id: 104,
              head_sha: HEAD,
              event: "pull_request",
              status: "completed",
              conclusion: "success",
              path: WORKFLOW_FILE,
              check_suite_id: 504,
            },
          ],
        } as T;
      }
      if (path === `/check-suites/504/check-runs?check_name=${CHECK}&per_page=100`) {
        return { check_runs: [{ name: CHECK, conclusion: "failure" }] } as T;
      }
      throw new Error(`unexpected GET ${path}`);
    },
    async downloadArtifactZip() {
      return planZip;
    },
  };
  expect(await verifiedOnPull(MERGE, createGithubAsked(foreignOnlyClient))).toBeUndefined();

  const planArtifactClient: GithubClient = {
    async getJson<T>(path: string) {
      if (path === `/commits/${MERGE}`) return { commit: { tree: { sha: TREE_1 } } } as T;
      if (path === `/commits/${MERGE}/pulls`) {
        return [{ number: 51, merged_at: "2026-01-01T00:00:00Z", merge_commit_sha: MERGE, head: { sha: HEAD } }] as T;
      }
      if (path.startsWith("/actions/workflows/ci.yml/runs")) {
        return {
          workflow_runs: [
            {
              id: 201,
              head_sha: HEAD,
              event: "pull_request",
              status: "completed",
              conclusion: "success",
              path: WORKFLOW_FILE,
              check_suite_id: 601,
            },
          ],
        } as T;
      }
      if (path === `/check-suites/601/check-runs?check_name=${CHECK}&per_page=100`) {
        return { check_runs: [{ name: CHECK, conclusion: "success" }] } as T;
      }
      if (path === "/actions/runs/201/artifacts?per_page=100") {
        return { artifacts: [{ id: 801, name: "pol-test-plan-201", expired: false }] } as T;
      }
      throw new Error(`unexpected GET ${path}`);
    },
    async downloadArtifactZip(id) {
      return id === 801 ? planZip : undefined;
    },
  };
  expect(await verifiedOnPull(MERGE, createGithubAsked(planArtifactClient))).toEqual({ pull: 51, runId: 201 });

  const legacyArtifactClient: GithubClient = {
    async getJson<T>(path: string) {
      if (path === `/commits/${MERGE}`) return { commit: { tree: { sha: TREE_1 } } } as T;
      if (path === `/commits/${MERGE}/pulls`) {
        return [{ number: 51, merged_at: "2026-01-01T00:00:00Z", merge_commit_sha: MERGE, head: { sha: HEAD } }] as T;
      }
      if (path.startsWith("/actions/workflows/ci.yml/runs")) {
        return {
          workflow_runs: [
            {
              id: 301,
              head_sha: HEAD,
              event: "pull_request",
              status: "completed",
              conclusion: "success",
              path: WORKFLOW_FILE,
              check_suite_id: 701,
            },
          ],
        } as T;
      }
      if (path === `/check-suites/701/check-runs?check_name=${CHECK}&per_page=100`) {
        return { check_runs: [{ name: CHECK, conclusion: "success" }] } as T;
      }
      if (path === "/actions/runs/301/artifacts?per_page=100") {
        return {
          artifacts: [
            { id: 901, name: "pol-test-plan-301", expired: true },
            { id: 902, name: "pol-test-digests-301", expired: false },
          ],
        } as T;
      }
      throw new Error(`unexpected GET ${path}`);
    },
    async downloadArtifactZip(id) {
      return id === 902 ? legacyZip : undefined;
    },
  };
  expect(await verifiedOnPull(MERGE, createGithubAsked(legacyArtifactClient))).toEqual({ pull: 51, runId: 301 });
});
