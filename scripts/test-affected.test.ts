import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildWorkspaceGraph, detectChangedFiles, parseCliArgs, resolveAffected } from "./test-affected.ts";

function makeLockfile(opts: {
  readonly betaVersion?: string;
  readonly betaDeps?: Readonly<Record<string, string>>;
  readonly extVersion?: string;
  readonly extIntegrity?: string;
}): string {
  return JSON.stringify(
    {
      name: "pol",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": {
          name: "pol",
          workspaces: ["packages/*", "market/*"],
          devDependencies: {
            vitest: "4.1.12",
          },
        },
        "packages/base": {
          name: "@pol/base",
          version: "0.1.0",
        },
        "packages/kit": {
          name: "@pol/kit",
          version: "0.1.0",
          dependencies: {
            "@pol/base": "*",
          },
        },
        "market/alpha": {
          name: "@pol-market/alpha",
          version: "0.1.0",
          dependencies: {
            "@pol/kit": "*",
          },
        },
        "market/beta": {
          name: "@pol-market/beta",
          version: opts.betaVersion ?? "0.1.0",
          ...(opts.betaDeps ? { dependencies: opts.betaDeps } : {}),
        },
        "node_modules/@pol-market/beta": {
          resolved: "market/beta",
          link: true,
        },
        "node_modules/vitest": {
          version: opts.extVersion ?? "4.1.12",
          resolved: "https://registry.npmjs.org/vitest/-/vitest-4.1.12.tgz",
          integrity: opts.extIntegrity ?? "sha512-base",
        },
      },
    },
    null,
    2,
  );
}

function makeFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-affected-"));
  const writePkg = (rel: string, name: string, deps: Record<string, string>, srcText: string, hasTest = true) => {
    mkdirSync(join(dir, rel, "src"), { recursive: true });
    if (hasTest) {
      mkdirSync(join(dir, rel, "test"), { recursive: true });
      writeFileSync(join(dir, rel, "test", "unit.test.ts"), "export {};\n");
    }
    writeFileSync(join(dir, rel, "package.json"), JSON.stringify({ name, version: "0.1.0", dependencies: deps }, null, 2));
    writeFileSync(join(dir, rel, "src", "index.ts"), srcText);
  };

  writePkg("packages/base", "@pol/base", {}, "export const BASE = 1;\n");
  writePkg("packages/kit", "@pol/kit", { "@pol/base": "*" }, 'import { BASE } from "@pol/base";\nexport const KIT = BASE;\n');
  writePkg("market/alpha", "@pol-market/alpha", { "@pol/kit": "*" }, 'import { KIT } from "@pol/kit";\nexport const ALPHA = KIT;\n');
  writePkg("market/beta", "@pol-market/beta", {}, "export const BETA = 2;\n");

  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts", "foo.ts"), "export const FOO = 1;\n");
  writeFileSync(join(dir, "scripts", "foo.test.ts"), "export {};\n");
  writeFileSync(join(dir, "package-lock.json"), makeLockfile({}));
  return dir;
}

function initGitFixture(root: string): void {
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "config", "user.email", "test@zuzalu.org"]);
  execFileSync("git", ["-C", root, "config", "user.name", "Test Runner"]);
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "chore: initial fixture"]);
}

describe("scripts/test-affected", () => {
  it("resolves transitive reverse-dependency test targets, --direct mode, script tests, and root triggers", () => {
    const root = makeFixture();
    try {
      const graph = buildWorkspaceGraph(root);
      expect(graph.size).toBe(4);

      const leaf = resolveAffected(root, graph, ["market/beta/src/index.ts"]);
      expect(leaf).toEqual({
        all: false,
        targets: ["market/beta/test"],
        packages: ["@pol-market/beta"],
      });

      const transitive = resolveAffected(root, graph, ["packages/kit/src/index.ts"]);
      expect(transitive).toEqual({
        all: false,
        targets: ["market/alpha/test", "packages/kit/test"],
        packages: ["@pol-market/alpha", "@pol/kit"],
      });

      const direct = resolveAffected(root, graph, ["packages/kit/src/index.ts"], { directOnly: true });
      expect(direct.targets).toEqual(["packages/kit/test"]);

      const scriptChange = resolveAffected(root, graph, ["scripts/foo.ts", "docs/README.md"]);
      expect(scriptChange.targets).toEqual(["scripts/foo.test.ts"]);

      writeFileSync(join(root, "scripts/words-live.test.ts"), "export {};\n");
      expect(resolveAffected(root, graph, ["packages/kit/src/index.ts"], { directOnly: true }).targets).toEqual([
        "packages/kit/test",
        "scripts/words-live.test.ts",
      ]);
      expect(resolveAffected(root, graph, ["scripts/foo.ts"]).targets).toEqual(["scripts/foo.test.ts"]);

      const docsOnly = resolveAffected(root, graph, ["ARCHITECTURE.md"]);
      expect(docsOnly).toEqual({ all: false, targets: [], packages: [] });

      const rootConfig = resolveAffected(root, graph, ["tsconfig.json"]);
      expect(rootConfig.all).toBe(true);

      const unbackedLockfile = resolveAffected(root, graph, ["package-lock.json"]);
      expect(unbackedLockfile.all).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ignores workspace self-version bumps in package-lock.json while triggering full suite on real dependency changes", () => {
    const root = makeFixture();
    try {
      initGitFixture(root);
      const graph = buildWorkspaceGraph(root);

      writeFileSync(
        join(root, "market", "beta", "package.json"),
        JSON.stringify({ name: "@pol-market/beta", version: "0.1.1", dependencies: {} }, null, 2),
      );
      writeFileSync(join(root, "package-lock.json"), makeLockfile({ betaVersion: "0.1.1" }));
      const versionOnlyChanged = detectChangedFiles(root, "HEAD");
      expect(versionOnlyChanged).toEqual(["market/beta/package.json", "package-lock.json"]);
      expect(resolveAffected(root, graph, versionOnlyChanged)).toEqual({
        all: false,
        targets: ["market/beta/test"],
        packages: ["@pol-market/beta"],
      });
      expect(resolveAffected(root, graph, ["package-lock.json"])).toEqual({
        all: false,
        targets: [],
        packages: [],
      });

      writeFileSync(join(root, "package-lock.json"), makeLockfile({ betaVersion: "0.1.1", extVersion: "4.1.13" }));
      expect(resolveAffected(root, graph, ["package-lock.json"]).all).toBe(true);

      writeFileSync(join(root, "package-lock.json"), makeLockfile({ betaVersion: "0.1.1", extIntegrity: "sha512-mutated" }));
      expect(resolveAffected(root, graph, ["package-lock.json"]).all).toBe(true);

      writeFileSync(join(root, "package-lock.json"), makeLockfile({ betaVersion: "0.1.1", betaDeps: { "@pol/base": "*" } }));
      expect(resolveAffected(root, graph, ["package-lock.json"]).all).toBe(true);

      execFileSync("git", ["-C", root, "checkout", "-q", "-B", "main"]);
      execFileSync("git", ["-C", root, "checkout", "--", "."]);
      execFileSync("git", ["-C", root, "checkout", "-q", "-b", "feat/bump"]);
      writeFileSync(
        join(root, "market", "beta", "package.json"),
        JSON.stringify({ name: "@pol-market/beta", version: "0.1.2", dependencies: {} }, null, 2),
      );
      writeFileSync(join(root, "package-lock.json"), makeLockfile({ betaVersion: "0.1.2" }));
      execFileSync("git", ["-C", root, "add", "."]);
      execFileSync("git", ["-C", root, "commit", "-q", "-m", "feat(beta): bump to 0.1.2"]);

      execFileSync("git", ["-C", root, "checkout", "-q", "main"]);
      writeFileSync(join(root, "package-lock.json"), makeLockfile({ extVersion: "4.1.99" }));
      execFileSync("git", ["-C", root, "add", "package-lock.json"]);
      execFileSync("git", ["-C", root, "commit", "-q", "-m", "chore: advance main lockfile"]);

      execFileSync("git", ["-C", root, "checkout", "-q", "feat/bump"]);
      const divergedChanged = detectChangedFiles(root, "main");
      expect(divergedChanged).toEqual(["market/beta/package.json", "package-lock.json"]);
      expect(resolveAffected(root, graph, divergedChanged, { base: "main" })).toEqual({
        all: false,
        targets: ["market/beta/test"],
        packages: ["@pol-market/beta"],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("parses CLI flags while forwarding remaining arguments to Vitest", () => {
    expect(parseCliArgs(["--base", "HEAD~1", "--direct", "--list", "-t", "range"])).toEqual({
      base: "HEAD~1",
      directOnly: true,
      listOnly: true,
      vitestArgs: ["-t", "range"],
    });
  });
});
