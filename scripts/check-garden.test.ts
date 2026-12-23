import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { check } from "./check-garden.ts";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function fixture(files: Record<string, string>): string {
  dir = mkdtempSync(join(tmpdir(), "pol-garden-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("check-garden dead-code and orphan-file pruner", () => {
  test("passes reachable modules, worker URLs, and referenced internal exports", () => {
    const root = fixture({
      "packages/demo/package.json": JSON.stringify({
        name: "@pol/demo",
        exports: { ".": "./src/index.ts", "./svc/*": "./src/svc/*.ts" },
      }),
      "packages/demo/src/index.ts": `import { usedFn } from "./helper.ts";\nexport const run = () => new Worker(new URL("./worker.ts", import.meta.url)) && usedFn();`,
      "packages/demo/src/helper.ts": "export function usedFn(): number { return 42; }",
      "packages/demo/src/svc/ping.ts": "export interface PingContract { readonly ok: boolean; }",
      "packages/demo/src/worker.ts": "const ok = 1; void ok;",
    });
    expect(check(root)).toEqual([]);
  });

  test("flags broken package.json exports, orphaned src files, and dead internal exports with Fix guidance", () => {
    const root = fixture({
      "packages/demo/package.json": JSON.stringify({
        name: "@pol/demo",
        exports: { ".": "./src/index.ts", "./missing": "./src/ghost.ts" },
      }),
      "packages/demo/src/index.ts": `import { live } from "./internal.ts";\nexport const out = live;`,
      "packages/demo/src/internal.ts":
        "export const live = 1;\nexport function deadHelper(): number { return 0; }\nexport type DeadType = string;",
      "packages/demo/src/orphan.ts": "export const forgotten = true;",
    });
    const problems = check(root);
    expect(problems.some((p) => p.includes("broken-export") && p.includes("./src/ghost.ts") && p.includes("Fix:"))).toBe(true);
    expect(problems.some((p) => p.includes("packages/demo/src/orphan.ts: orphan-file") && p.includes("Fix:"))).toBe(true);
    expect(
      problems.some(
        (p) => p.includes("packages/demo/src/internal.ts: unused-export") && p.includes("deadHelper") && p.includes("DeadType"),
      ),
    ).toBe(true);
  });
});
