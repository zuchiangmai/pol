import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importsOf } from "./check-deps.ts";
import {
  buildDigestManifest,
  CACHE_SCHEMA,
  computeAllTestDigests,
  loadPassSet,
  loadTimingsFile,
  mergePassCache,
  mergeTimings,
  mergeTimingsDir,
  packageNameOfSpecifier,
  scanModuleText,
  stripCommentsPreserveStrings,
  writePassCacheFile,
  writeTimingsFile,
} from "./test-cache.ts";

const REPO_ROOT = join(import.meta.dirname, "..");
const SKIP = new Set([".git", "node_modules", "dist", ".worktrees", ".delta", ".claude", ".cache"]);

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
  writeFileSync(join(dir, "scripts", "build-market.ts"), "export async function buildApp(t: string) { return t; }\n");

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
    'import { buildApp } from "../../../scripts/build-market.ts";\nconst a = buildApp("alpha");\n',
  );
  writeFileSync(
    join(dir, "apps/cli/test/escape.test.ts"),
    'import { join } from "node:path";\nconst root = join(import.meta.dirname, "../../..");\n',
  );
  writeFileSync(join(dir, "README.md"), "hello\n");
  return dir;
}

describe("scripts/test-cache", () => {
  it("extracts every import specifier found by Vite parseAst across the entire repository", () => {
    const missing: string[] = [];
    const walk = (rel: string): void => {
      const full = rel === "" ? REPO_ROOT : join(REPO_ROOT, rel);
      for (const name of readdirSync(full)) {
        if (SKIP.has(name)) continue;
        const path = rel === "" ? name : `${rel}/${name}`;
        const st = statSync(join(REPO_ROOT, path));
        if (st.isDirectory()) walk(path);
        else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name) && !name.endsWith(".d.ts")) {
          const text = readFileSync(join(REPO_ROOT, path), "utf8");
          const expected = importsOf(text, path).map((x) => x.specifier);
          const actual = new Set(scanModuleText(text).specifiers);
          for (const spec of expected) {
            if (!actual.has(spec)) missing.push(`${path}: ${spec}`);
          }
        }
      }
    };
    walk("");
    expect(missing).toEqual([]);
  }, 30_000);

  it("handles regex literals containing comment-like sequences and resolves bare package names", () => {
    const sample = 'const rx = /[/*]//g;\n// import "fake"\nimport { x } from "@pol/zu/sub?raw";\n';
    const stripped = stripCommentsPreserveStrings(sample);
    expect(stripped.stripped).not.toContain("fake");
    const mod = scanModuleText(sample);
    expect(mod.specifiers).toEqual(["@pol/zu/sub?raw"]);
    expect(packageNameOfSpecifier("@pol/zu/sub?raw")).toBe("@pol/zu");
    expect(packageNameOfSpecifier("node:fs")).toBeUndefined();
    expect(packageNameOfSpecifier("./local.ts")).toBeUndefined();
  });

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

      writeFileSync(join(root, "packages/locale/src/index.ts"), "export const LANG = 'zh-Hans';\n");
      const afterLocale = computeAllTestDigests(root);
      for (const [k, v] of afterLocale) {
        expect(v).not.toBe(afterBase.get(k));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reruns every test when the script or an app name that makes the Traditional Chinese packs changes, and not for a version", () => {
    const root = writeFixtureRepo();
    try {
      const base = computeAllTestDigests(root);
      writeFileSync(join(root, "scripts/hant-words.ts"), "export const Z = 2;\n");
      const afterScript = computeAllTestDigests(root);
      for (const [k, v] of afterScript) expect(v).not.toBe(base.get(k));

      const manifest = { name: "@pol-market/beta", version: "0.1.0", pol: { name: "beta", title: "测试", summary: "" } };
      writeFileSync(join(root, "market/beta/package.json"), JSON.stringify(manifest));
      const named = computeAllTestDigests(root);
      for (const [k, v] of named) expect(v).not.toBe(afterScript.get(k));

      writeFileSync(join(root, "market/beta/package.json"), JSON.stringify({ ...manifest, version: "0.1.1" }));
      const bumped = computeAllTestDigests(root);
      expect(bumped.get("packages/kit/test/unit.test.ts")).toBe(named.get("packages/kit/test/unit.test.ts"));
      expect(bumped.get("market/beta/test/unit.test.ts")).not.toBe(named.get("market/beta/test/unit.test.ts"));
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
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
