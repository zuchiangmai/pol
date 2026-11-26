import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildWorkspaceGraph, parseCliArgs, resolveAffected } from "./test-affected.ts";

function makeFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-affected-"));
  const writePkg = (rel: string, name: string, deps: Record<string, string>, srcText: string, hasTest = true) => {
    mkdirSync(join(dir, rel, "src"), { recursive: true });
    if (hasTest) {
      mkdirSync(join(dir, rel, "test"), { recursive: true });
      writeFileSync(join(dir, rel, "test", "unit.test.ts"), "// test\n");
    }
    writeFileSync(join(dir, rel, "package.json"), JSON.stringify({ name, dependencies: deps }, null, 2));
    writeFileSync(join(dir, rel, "src", "index.ts"), srcText);
  };

  writePkg("packages/base", "@pol/base", {}, "export const BASE = 1;\n");
  writePkg("packages/kit", "@pol/kit", { "@pol/base": "*" }, 'import { BASE } from "@pol/base";\nexport const KIT = BASE;\n');
  writePkg("market/alpha", "@pol-market/alpha", { "@pol/kit": "*" }, 'import { KIT } from "@pol/kit";\nexport const ALPHA = KIT;\n');
  writePkg("market/beta", "@pol-market/beta", {}, "export const BETA = 2;\n");

  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts", "foo.ts"), "export const FOO = 1;\n");
  writeFileSync(join(dir, "scripts", "foo.test.ts"), "// test\n");
  return dir;
}

describe("scripts/test-affected", () => {
  it("resolves transitive reverse-dependency test targets, --direct mode, script tests, and root triggers", () => {
    const root = makeFixture();
    try {
      const graph = buildWorkspaceGraph(root);
      expect(graph.size).toBe(4);

      // Leaf change only runs that leaf package's tests.
      const leaf = resolveAffected(root, graph, ["market/beta/src/index.ts"]);
      expect(leaf).toEqual({
        all: false,
        targets: ["market/beta/test"],
        packages: ["@pol-market/beta"],
      });

      // Mid-layer change walks transitive reverse dependents (`@pol/kit` -> `@pol-market/alpha`), skipping unrelated `beta`.
      const transitive = resolveAffected(root, graph, ["packages/kit/src/index.ts"]);
      expect(transitive).toEqual({
        all: false,
        targets: ["market/alpha/test", "packages/kit/test"],
        packages: ["@pol-market/alpha", "@pol/kit"],
      });

      // `--direct` limits execution to the directly edited package.
      const direct = resolveAffected(root, graph, ["packages/kit/src/index.ts"], { directOnly: true });
      expect(direct.targets).toEqual(["packages/kit/test"]);

      // Script file maps to its companion `*.test.ts`.
      const scriptChange = resolveAffected(root, graph, ["scripts/foo.ts", "docs/README.md"]);
      expect(scriptChange.targets).toEqual(["scripts/foo.test.ts"]);

      // Docs-only change runs zero test suites.
      const docsOnly = resolveAffected(root, graph, ["ARCHITECTURE.md"]);
      expect(docsOnly).toEqual({ all: false, targets: [], packages: [] });

      // Root tsconfig triggers full suite.
      const rootConfig = resolveAffected(root, graph, ["tsconfig.json"]);
      expect(rootConfig.all).toBe(true);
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
