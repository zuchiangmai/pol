import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  buildDigestManifestFromDigests,
  CACHE_SCHEMA,
  loadPassSet,
  loadTimingsFile,
  mergeDigestManifestFile,
  mergePassCache,
  mergeTimings,
  mergeTimingsDir,
  writePassCacheFile,
  writeTimingsFile,
} from "./test-cache.ts";
import { buildDigestManifest, computeAllTestDigests } from "./test-digests.ts";

function writeFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-test-cache-"));
  writeFileSync(join(dir, ".node-version"), "24\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", private: true }, null, 2));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }, null, 2));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }, null, 2));
  writeFileSync(join(dir, "vitest.config.ts"), "export default {};\n");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts", "test-cache.ts"), "export const X = 1;\n");
  writeFileSync(join(dir, "scripts", "test-shard.ts"), "export const Y = 1;\n");
  writeFileSync(join(dir, "scripts", "hant-words.ts"), "export const Z = 1;\n");
  writeFileSync(join(dir, "scripts", "build-market.ts"), "export async function buildApp(dir: string) { return dir; }\n");

  mkdirSync(join(dir, "packages/locale/src"), { recursive: true });
  mkdirSync(join(dir, "packages/locale/test"), { recursive: true });
  writeFileSync(join(dir, "packages/locale/package.json"), JSON.stringify({ name: "@pol/locale" }));
  writeFileSync(join(dir, "packages/locale/src/index.ts"), "export const LANG = 'en';\n");
  writeFileSync(join(dir, "packages/locale/test/hans-setup.ts"), "export const SETUP = true;\n");

  const addPkg = (rel: string, name: string, deps: Record<string, string>, src: string, testCode: string) => {
    mkdirSync(join(dir, rel, "src"), { recursive: true });
    mkdirSync(join(dir, rel, "test"), { recursive: true });
    writeFileSync(join(dir, rel, "package.json"), JSON.stringify({ name, dependencies: deps }, null, 2));
    writeFileSync(join(dir, rel, "src", "index.ts"), src);
    writeFileSync(join(dir, rel, "test", "unit.test.ts"), testCode);
  };

  addPkg("packages/base", "@pol/base", {}, "export const BASE = 1;\n", 'import { BASE } from "../src/index.ts";\n');
  addPkg(
    "packages/kit",
    "@pol/kit",
    { "@pol/base": "*" },
    'import { BASE } from "@pol/base";\nexport const KIT = BASE + 1;\n',
    'import { KIT } from "../src/index.ts";\n',
  );
  writeFileSync(join(dir, "packages/kit/test/rig.ts"), "export const RIG = 'v1';\n");

  addPkg(
    "market/alpha",
    "@pol-market/alpha",
    { "@pol/kit": "*" },
    'import { KIT } from "@pol/kit";\nexport const ALPHA = KIT;\n',
    'import { RIG } from "../../../packages/kit/test/rig.ts";\nimport { ALPHA } from "../src/index.ts";\n',
  );
  addPkg("market/beta", "@pol-market/beta", {}, "export const BETA = 42;\n", 'import { BETA } from "../src/index.ts";\n');
  addPkg(
    "apps/cli",
    "@pol/cli",
    {},
    "export const CLI = true;\n",
    'import { join } from "node:path";\nimport { buildApp } from "../../../scripts/build-market.ts";\nconst MARKET = join(import.meta.dirname, "../../../market");\nconst a = buildApp(join(MARKET, "alpha"));\n',
  );
  writeFileSync(
    join(dir, "apps/cli/test/escape.test.ts"),
    'import { readdirSync } from "node:fs";\nimport { join } from "node:path";\nreaddirSync(join(import.meta.dirname, "../../.."));\n',
  );
  writeFileSync(join(dir, "README.md"), "hello\n");
  return dir;
}

describe("scripts/test-cache", () => {
  it("invalidates only affected transitive packages, buildApp targets, cross-package helpers, and repo-wide tests", () => {
    const root = writeFixtureRepo();
    try {
      const base = computeAllTestDigests(root);
      expect(base.size).toBe(6);

      writeFileSync(join(root, "market/beta/src/index.ts"), "export const BETA = 99;\n");
      const afterBeta = computeAllTestDigests(root);
      expect(afterBeta.get("market/beta/test/unit.test.ts")).not.toBe(base.get("market/beta/test/unit.test.ts"));
      expect(afterBeta.get("apps/cli/test/escape.test.ts")).not.toBe(base.get("apps/cli/test/escape.test.ts"));
      expect(afterBeta.get("market/alpha/test/unit.test.ts")).toBe(base.get("market/alpha/test/unit.test.ts"));
      expect(afterBeta.get("packages/base/test/unit.test.ts")).toBe(base.get("packages/base/test/unit.test.ts"));
      expect(afterBeta.get("packages/kit/test/unit.test.ts")).toBe(base.get("packages/kit/test/unit.test.ts"));
      expect(afterBeta.get("apps/cli/test/unit.test.ts")).toBe(base.get("apps/cli/test/unit.test.ts"));

      writeFileSync(join(root, "market/alpha/src/index.ts"), 'import { KIT } from "@pol/kit";\nexport const ALPHA = KIT + 5;\n');
      const afterAlpha = computeAllTestDigests(root);
      expect(afterAlpha.get("market/alpha/test/unit.test.ts")).not.toBe(afterBeta.get("market/alpha/test/unit.test.ts"));
      expect(afterAlpha.get("apps/cli/test/unit.test.ts")).not.toBe(afterBeta.get("apps/cli/test/unit.test.ts"));
      expect(afterAlpha.get("market/beta/test/unit.test.ts")).toBe(afterBeta.get("market/beta/test/unit.test.ts"));

      writeFileSync(join(root, "packages/kit/test/rig.ts"), "export const RIG = 'v2';\n");
      const afterRig = computeAllTestDigests(root);
      expect(afterRig.get("market/alpha/test/unit.test.ts")).not.toBe(afterAlpha.get("market/alpha/test/unit.test.ts"));
      expect(afterRig.get("packages/kit/test/unit.test.ts")).toBe(afterAlpha.get("packages/kit/test/unit.test.ts"));

      writeFileSync(join(root, "packages/base/src/index.ts"), "export const BASE = 2;\n");
      const afterBase = computeAllTestDigests(root);
      expect(afterBase.get("packages/base/test/unit.test.ts")).not.toBe(afterRig.get("packages/base/test/unit.test.ts"));
      expect(afterBase.get("packages/kit/test/unit.test.ts")).not.toBe(afterRig.get("packages/kit/test/unit.test.ts"));
      expect(afterBase.get("market/alpha/test/unit.test.ts")).not.toBe(afterRig.get("market/alpha/test/unit.test.ts"));
      expect(afterBase.get("market/beta/test/unit.test.ts")).toBe(afterRig.get("market/beta/test/unit.test.ts"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reruns every test when the runner changes, and only the tests that can look a word up when the words change", () => {
    const root = writeFixtureRepo();
    const l10n = "packages/locale/src/locale/l10n";
    try {
      mkdirSync(join(root, l10n, "hans"), { recursive: true });
      writeFileSync(join(root, l10n, "hans/beta.json"), '{"1":"一"}\n');
      writeFileSync(join(root, l10n, "load.ts"), 'import "../i18n.ts";\n');
      writeFileSync(join(root, "packages/locale/src/locale/i18n.ts"), "export const use = 1;\n");
      writeFileSync(join(root, "market/beta/src/index.ts"), 'import "@pol/locale";\nexport const BETA = 42;\n');
      writeFileSync(
        join(root, "packages/locale/src/index.ts"),
        'export * from "./locale/i18n.ts";\nexport * from "./locale/l10n/load.ts";\n',
      );
      writeFileSync(join(root, "packages/locale/package.json"), JSON.stringify({ name: "@pol/locale", exports: "./src/index.ts" }));
      const changed = (write: () => void): string[] => {
        const before = computeAllTestDigests(root);
        write();
        return [...computeAllTestDigests(root)].filter(([test, digest]) => before.get(test) !== digest).map(([test]) => test);
      };
      const everything = [...computeAllTestDigests(root).keys()];
      const words = ["apps/cli/test/escape.test.ts", "market/beta/test/unit.test.ts"];

      expect(changed(() => writeFileSync(join(root, "vitest.config.ts"), "export default { test: {} };\n"))).toEqual(everything);
      expect(changed(() => writeFileSync(join(root, "packages/locale/test/hans-setup.ts"), "export const SETUP = 2;\n"))).toEqual(
        everything,
      );
      expect(changed(() => writeFileSync(join(root, l10n, "hans/beta.json"), '{"1":"壹"}\n'))).toEqual(words);

      const manifest = { name: "@pol-market/alpha", version: "0.1.0", pol: { name: "alpha", title: "测试", summary: "" } };
      const write = (value: unknown) => () => writeFileSync(join(root, "market/alpha/package.json"), JSON.stringify(value));
      changed(write(manifest));
      const own = ["apps/cli/test/escape.test.ts", "apps/cli/test/unit.test.ts", "market/alpha/test/unit.test.ts"];
      expect(changed(write({ ...manifest, pol: { ...manifest.pol, title: "改名" } }))).toEqual([...own, "market/beta/test/unit.test.ts"]);
      expect(changed(write({ ...manifest, pol: { ...manifest.pol, title: "改名" }, version: "0.1.1" }))).toEqual(own.slice(0, 2));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("isolates per-test file imports, workspace subpath exports, and URL worker imports", () => {
    const root = writeFixtureRepo();
    try {
      mkdirSync(join(root, "packages/subkit/src"), { recursive: true });
      writeFileSync(
        join(root, "packages/subkit/package.json"),
        JSON.stringify(
          {
            name: "@pol/subkit",
            exports: {
              ".": "./src/index.ts",
              "./extra": "./src/extra.ts",
            },
          },
          null,
          2,
        ),
      );
      writeFileSync(join(root, "packages/subkit/src/index.ts"), "export const MAIN = 1;\n");
      writeFileSync(join(root, "packages/subkit/src/extra.ts"), "export const EXTRA = 1;\n");

      mkdirSync(join(root, "market/isolated/src"), { recursive: true });
      mkdirSync(join(root, "market/isolated/test"), { recursive: true });
      writeFileSync(
        join(root, "market/isolated/package.json"),
        JSON.stringify({ name: "@pol-market/isolated", dependencies: { "@pol/kit": "*", "@pol/subkit": "*" } }, null, 2),
      );
      writeFileSync(join(root, "market/isolated/src/index.ts"), 'import { KIT } from "@pol/kit";\nexport const SHELL = KIT;\n');
      writeFileSync(join(root, "market/isolated/src/db.ts"), "export const DB = 1;\n");
      writeFileSync(join(root, "market/isolated/src/worker.ts"), 'import { EXTRA } from "@pol/subkit/extra";\nexport const W = EXTRA;\n');
      writeFileSync(join(root, "market/isolated/test/unit.test.ts"), 'import { SHELL } from "../src/index.ts";\nexport const U = SHELL;\n');
      writeFileSync(join(root, "market/isolated/test/db.test.ts"), 'import { DB } from "../src/db.ts";\nexport const D = DB;\n');
      writeFileSync(join(root, "market/isolated/test/main-sub.test.ts"), 'import { MAIN } from "@pol/subkit";\nexport const M = MAIN;\n');
      writeFileSync(
        join(root, "market/isolated/test/worker.test.ts"),
        'const u = new URL("../src/worker.ts", import.meta.url);\nexport const H = u.href;\n',
      );

      const base = computeAllTestDigests(root);

      writeFileSync(join(root, "packages/kit/src/index.ts"), 'import { BASE } from "@pol/base";\nexport const KIT = BASE + 99;\n');
      const afterKit = computeAllTestDigests(root);
      expect(afterKit.get("market/isolated/test/unit.test.ts")).not.toBe(base.get("market/isolated/test/unit.test.ts"));
      expect(afterKit.get("market/isolated/test/db.test.ts")).toBe(base.get("market/isolated/test/db.test.ts"));

      writeFileSync(join(root, "packages/subkit/src/extra.ts"), "export const EXTRA = 2;\n");
      const afterExtra = computeAllTestDigests(root);
      expect(afterExtra.get("market/isolated/test/main-sub.test.ts")).toBe(afterKit.get("market/isolated/test/main-sub.test.ts"));
      expect(afterExtra.get("market/isolated/test/worker.test.ts")).not.toBe(afterKit.get("market/isolated/test/worker.test.ts"));

      writeFileSync(
        join(root, "packages/subkit/package.json"),
        JSON.stringify(
          {
            name: "@pol/subkit",
            exports: {
              ".": "./src/index.ts",
              "./extra": "./src/extra.ts",
              "./new": "./src/extra.ts",
            },
          },
          null,
          2,
        ),
      );
      const afterNewExport = computeAllTestDigests(root);
      expect(afterNewExport.get("market/isolated/test/main-sub.test.ts")).toBe(afterExtra.get("market/isolated/test/main-sub.test.ts"));

      writeFileSync(join(root, "packages/subkit/src/index.ts"), "export const MAIN = 2;\n");
      const afterMain = computeAllTestDigests(root);
      expect(afterMain.get("market/isolated/test/main-sub.test.ts")).not.toBe(afterNewExport.get("market/isolated/test/main-sub.test.ts"));
      expect(afterMain.get("market/isolated/test/db.test.ts")).toBe(afterNewExport.get("market/isolated/test/db.test.ts"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("merges, deduplicates, bounds, and reloads pass cache files", () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-pass-cache-"));
    try {
      const h1 = "a".repeat(64);
      const h2 = "b".repeat(64);
      const h3 = "c".repeat(64);
      const h4 = "d".repeat(64);
      const cachePath = join(dir, "digests.json");

      expect(loadPassSet(cachePath).size).toBe(0);
      expect(writePassCacheFile(cachePath, [h1, h2], 3)).toBe(2);
      expect(writePassCacheFile(cachePath, [h2], 3)).toBe(0);
      expect(writePassCacheFile(cachePath, [h3, h4], 3)).toBe(2);

      const loaded = loadPassSet(cachePath);
      expect([...loaded]).toEqual([h2, h3, h4]);

      const merged = mergePassCache([h1, h2], [h2, h3], 2);
      expect(merged).toEqual({ digests: [h2, h3], added: 1 });

      writeFileSync(cachePath, JSON.stringify({ version: 1, schema: `${CACHE_SCHEMA}-other`, digests: [h1] }));
      expect(loadPassSet(cachePath).size).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("merges shard timings with EMA smoothing, prunes removed files, and validates manifest SHAs", () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-timings-"));
    try {
      mkdirSync(join(dir, "packages/a/src"), { recursive: true });
      mkdirSync(join(dir, "packages/a/test"), { recursive: true });
      writeFileSync(join(dir, "packages/a/package.json"), JSON.stringify({ name: "@pol/a" }));
      writeFileSync(join(dir, "packages/a/src/index.ts"), "export const X = 1;\n");
      writeFileSync(join(dir, "packages/a/test/a.test.ts"), "export const T = 1;\n");

      const head = "a".repeat(40);
      const tree = "b".repeat(40);
      const manifest = buildDigestManifest(dir, { head, tree });
      expect(manifest.head).toBe(head);
      expect(manifest.tree).toBe(tree);
      expect(() => buildDigestManifest(dir, { head: "bad" })).toThrow(/Invalid --head/);

      const ema = mergeTimings(
        { "a.test.ts": 1000, "old.test.ts": 500 },
        { "a.test.ts": 2000, "b.test.ts": 400 },
        new Set(["a.test.ts", "b.test.ts"]),
        0.4,
      );
      expect(ema).toEqual({ timings: { "a.test.ts": 1400, "b.test.ts": 400 }, changed: true });

      const shardDir = join(dir, "shards");
      writeTimingsFile(join(shardDir, "shard-1.json"), { "packages/a/test/a.test.ts": 3200 });
      const cacheTimings = join(dir, "timings.json");
      const first = mergeTimingsDir(cacheTimings, shardDir, new Set(["packages/a/test/a.test.ts"]));
      expect(first).toEqual({ total: 1, measured: 1, changed: true });
      expect(loadTimingsFile(cacheTimings)).toEqual({ "packages/a/test/a.test.ts": 3200 });

      const fromMap = buildDigestManifestFromDigests(new Map([["packages/a/test/a.test.ts", "c".repeat(64)]]), { head, tree });
      const manifestPath = join(dir, "manifest.json");
      const cacheDigests = join(dir, "cache-digests.json");
      const cacheTimings2 = join(dir, "cache-timings.json");
      writeFileSync(manifestPath, JSON.stringify(fromMap));

      const mergedOnce = mergeDigestManifestFile(manifestPath, cacheDigests, { timingsFile: cacheTimings2, timingsDir: shardDir });
      expect(mergedOnce).toEqual({ totalDigests: 1, addedDigests: 1, measuredTimings: 1, totalTimings: 1, changed: true });
      expect([...loadPassSet(cacheDigests)]).toEqual(["c".repeat(64)]);
      expect(loadTimingsFile(cacheTimings2)).toEqual({ "packages/a/test/a.test.ts": 3200 });

      const mergedAgain = mergeDigestManifestFile(manifestPath, cacheDigests, { timingsFile: cacheTimings2, timingsDir: shardDir });
      expect(mergedAgain.changed).toBe(false);

      const badManifest = join(dir, "bad-manifest.json");
      writeFileSync(badManifest, JSON.stringify({ version: 1, schema: "old-schema", files: {} }));
      expect(() => mergeDigestManifestFile(badManifest, cacheDigests)).toThrow(/Incompatible digest manifest schema/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

interface Workflow {
  readonly jobs: Readonly<Record<string, { readonly steps: readonly { readonly with?: { readonly "sparse-checkout"?: string } }[] }>>;
}

it("merges a manifest with only the files that the Verify job checks out", () => {
  const repo = join(import.meta.dirname, "..");
  const { jobs } = parse(readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8")) as Workflow;
  const files = (jobs.verify?.steps ?? []).flatMap((step) => step.with?.["sparse-checkout"]?.trim().split("\n") ?? []);
  expect(files).toContain("scripts/test-cache.ts");
  const dir = mkdtempSync(join(tmpdir(), "pol-verify-checkout-"));
  try {
    for (const file of files) cpSync(join(repo, file), join(dir, file));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: 1, schema: CACHE_SCHEMA, files: { "a.test.ts": "a".repeat(64) } }));
    const run = spawnSync(process.execPath, ["scripts/test-cache.ts", "--merge-manifest", "manifest.json", "out/digests.json"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(run.stderr).toContain("merged 1 digest(s) (1 new)");
    expect(run.stdout).toBe("changed=true\n");
    expect(loadPassSet(join(dir, "out/digests.json"))).toEqual(new Set(["a".repeat(64)]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("records and writes the digests of a checkout from the command line", () => {
  const repo = join(import.meta.dirname, "..");
  const dir = mkdtempSync(join(tmpdir(), "pol-test-record-"));
  try {
    for (const path of ["package.json", "package-lock.json", "scripts", "packages/locale"]) {
      cpSync(join(repo, path), join(dir, path), { recursive: true, filter: (from) => !from.includes("node_modules") });
    }
    const run = (...args: readonly string[]) =>
      spawnSync(process.execPath, ["scripts/test-cache.ts", ...args], { cwd: dir, encoding: "utf8" });
    const recorded = run("--record", ".cache/digests.json");
    expect(recorded.stderr).toContain("test-cache: recorded");
    expect([recorded.status, recorded.stdout]).toEqual([0, "changed=true\n"]);
    expect(run("--write-manifest", ".cache/manifest.json").status).toBe(0);
    const { files } = JSON.parse(readFileSync(join(dir, ".cache/manifest.json"), "utf8")) as { readonly files: Record<string, string> };
    expect(Object.keys(files)).toContain("scripts/test-cache.test.ts");
    expect(loadPassSet(join(dir, ".cache/digests.json"))).toEqual(new Set(Object.values(files)));
    expect(run("--inputs", "scripts/test-cache.test.ts").stdout).toContain("scripts/test-cache.ts");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
