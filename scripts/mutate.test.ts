import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { parseAst } from "vite";
import { describe, expect, test } from "vitest";
import {
  applyMutant,
  buildSandbox,
  collectMutants,
  formatMutationReport,
  inferTestTargets,
  type MutantKind,
  parseMutateArgs,
  resolveTargetFiles,
  runMutationSuite,
  sampleMutants,
} from "./mutate.ts";

const WORKTREE_ROOT = join(import.meta.dirname, "..");

function createFixtureDir(prefix: string, files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return dir;
}

const identArb = fc.constantFrom("a", "b", "c", "count", "limit", "flag", "ready");
const eqOpArb = fc.constantFrom("===", "!==", "==", "!=");
const relOpArb = fc.constantFrom("<", "<=", ">", ">=");
const logOpArb = fc.constantFrom("&&", "||");

const atomArb = fc.oneof(
  identArb,
  fc.integer({ min: 0, max: 10 }).map(String),
  fc.constantFrom("true", "false"),
  identArb.map((id) => `!${id}`),
  identArb.map((id) => `!!${id}`),
  identArb.map((id) => `(${id} as number)`),
);

const cmpExprArb = fc
  .tuple(atomArb, fc.oneof(eqOpArb, relOpArb), atomArb, fc.boolean())
  .map(([left, op, right, wrapped]) => (wrapped ? `(${left}) ${op} (${right})` : `${left} ${op} ${right}`));

const condExprArb = fc.oneof(
  cmpExprArb,
  fc.tuple(cmpExprArb, logOpArb, cmpExprArb).map(([l, op, r]) => `${l} ${op} ${r}`),
  cmpExprArb.map((expr) => `!(${expr})`),
  fc.constantFrom("flag", "!ready", "true", "false"),
);

const stmtArb = fc.oneof(
  fc.tuple(condExprArb, fc.integer({ min: 1, max: 9 })).map(([cond, n]) => `  if (${cond}) {\n    acc += ${n};\n  }`),
  fc
    .tuple(condExprArb, fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 9 }))
    .map(([cond, n, m]) => `  if (${cond}) {\n    acc += ${n};\n  } else {\n    acc -= ${m};\n  }`),
  condExprArb.map((cond) => `  const check_${Math.abs(cond.length)} = ${cond}; if (check_${Math.abs(cond.length)}) { acc += 1; }`),
  fc.tuple(condExprArb, fc.boolean()).map(([cond, lit]) => `  acc = (${cond}) ? (acc + 1) : (${String(lit)} ? acc : 0);`),
  condExprArb.map((cond) => `  console.log(${cond});`),
  condExprArb.map((cond) => `  if (false) { throw new Error(${cond} ? "bad" : "worse"); }`),
);

const tsProgramArb = fc
  .array(stmtArb, { minLength: 1, maxLength: 6 })
  .map((stmts) =>
    [
      "export type Mode = true | false;",
      "export interface SampleInput { readonly enabled: boolean; }",
      "export function evaluate(a: number, b: number, c: number, count: number, limit: number, flag: boolean, ready: boolean): number {",
      "  let acc = 0;",
      ...stmts,
      "  return acc;",
      "}",
    ].join("\n"),
  );

describe("scripts/mutate property invariants", () => {
  test("every generated AST mutant is syntactically valid TypeScript under both Oxc and Node stripTypeScriptTypes and differs from source", () => {
    fc.assert(
      fc.property(tsProgramArb, (source) => {
        const mutants = collectMutants(source, "generated.ts");
        const repeat = collectMutants(source, "generated.ts");
        expect(repeat).toEqual(mutants);

        const ids = new Set<string>();
        for (const mutant of mutants) {
          expect(ids.has(mutant.id)).toBe(false);
          ids.add(mutant.id);
          expect(mutant.start).toBeGreaterThanOrEqual(0);
          expect(mutant.end).toBeLessThanOrEqual(source.length);
          expect(mutant.start).toBeLessThan(mutant.end);
          expect(source.slice(mutant.start, mutant.end)).toBe(mutant.original);
          expect(mutant.original).not.toBe(mutant.replacement);

          const mutated = applyMutant(source, mutant);
          expect(mutated).not.toBe(source);

          const oxcAst = parseAst(mutated, { lang: "ts" });
          expect(oxcAst.type).toBe("Program");

          const stripped = stripTypeScriptTypes(mutated);
          const jsAst = parseAst(stripped, { lang: "js" });
          expect(jsAst.type).toBe("Program");
        }
      }),
      { numRuns: 100 },
    );
  });

  test("sampleMutants is deterministic, bounded, duplicate-free, and preserves original order", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 500 }), { minLength: 0, maxLength: 80 }),
        fc.integer({ min: -5, max: 100 }),
        fc.integer({ min: -100_000, max: 100_000 }),
        (items, limit, seed) => {
          const indexed = items.map((value, idx) => ({ idx, value }));
          const first = sampleMutants(indexed, limit, seed);
          const second = sampleMutants(indexed, limit, seed);
          expect(first).toEqual(second);

          const expectedLen = limit <= 0 ? indexed.length : Math.min(indexed.length, limit);
          expect(first).toHaveLength(expectedLen);

          for (let i = 1; i < first.length; i++) {
            const prev = first[i - 1];
            const cur = first[i];
            expect(prev).toBeDefined();
            expect(cur).toBeDefined();
            if (prev && cur) expect(prev.idx).toBeLessThan(cur.idx);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  test("parseMutateArgs round-trips arbitrary flag combinations in any order", () => {
    const pathArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,6}(\/[a-z][a-z0-9.-]{0,6}){0,2}\.ts$/);
    const configArb = fc.record({
      target: pathArb,
      tests: fc.array(pathArb, { maxLength: 3 }),
      limit: fc.integer({ min: 0, max: 500 }),
      seed: fc.integer({ min: -10_000, max: 10_000 }),
      minScore: fc.integer({ min: 0, max: 100 }),
      timeoutMs: fc.integer({ min: 100, max: 60_000 }),
      dryRun: fc.boolean(),
      json: fc.boolean(),
      useEquals: fc.boolean(),
    });

    fc.assert(
      fc.property(
        configArb.chain((cfg) => {
          const pair = (flag: string, value: string): string[] => (cfg.useEquals ? [`${flag}=${value}`] : [flag, value]);
          const groups: string[][] = [
            pair("--target", cfg.target),
            ...cfg.tests.map((t) => pair("--test", t)),
            pair("--limit", String(cfg.limit)),
            pair("--seed", String(cfg.seed)),
            pair("--min-score", String(cfg.minScore)),
            pair("--timeout-ms", String(cfg.timeoutMs)),
            ...(cfg.dryRun ? [["--dry-run"]] : []),
            ...(cfg.json ? [["--json"]] : []),
          ];
          return fc.tuple(fc.constant(cfg), fc.shuffledSubarray(groups, { minLength: groups.length }));
        }),
        ([cfg, groups]) => {
          const parsed = parseMutateArgs(groups.flat());
          expect(parsed.help).toBe(false);
          expect(parsed.target).toBe(cfg.target);
          expect([...parsed.tests].sort()).toEqual([...cfg.tests].sort());
          expect(parsed.limit).toBe(cfg.limit);
          expect(parsed.seed).toBe(cfg.seed);
          expect(parsed.minScore).toBe(cfg.minScore);
          expect(parsed.timeoutMs).toBe(cfg.timeoutMs);
          expect(parsed.dryRun).toBe(cfg.dryRun);
          expect(parsed.json).toBe(cfg.json);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("scripts/mutate AST discovery and exclusions", () => {
  test("discovers all six mutant kinds with accurate 1-based line/col and skips non-runtime or noise zones", () => {
    const source = [
      `import type { Foo } from "./foo.ts";`,
      `export type AlwaysTrue = true;`,
      `declare const ambientFlag: true;`,
      `export function decide(x: number, y: number, active: boolean): boolean {`,
      `  console.log(x === y && true);`,
      `  if (x === y) return false;`,
      `  if (x < y && !active) {`,
      `    throw new Error(active ? "on" : "off");`,
      `  }`,
      `  return true;`,
      `}`,
      `export const obj = { true: 1 };`,
    ].join("\n");

    const mutants = collectMutants(source, "src/decide.ts");
    const kinds = new Set<MutantKind>(mutants.map((m) => m.kind));
    expect(kinds).toEqual(new Set<MutantKind>(["equality", "relational", "logical", "boolean", "unary-not", "branch-guard"]));

    expect(mutants.every((m) => m.line >= 6 && m.line <= 10)).toBe(true);
    expect(mutants.some((m) => m.line === 5)).toBe(false);
    expect(mutants.some((m) => m.line === 8)).toBe(false);
    expect(mutants.some((m) => m.line === 12)).toBe(false);

    const eqMutant = mutants.find((m) => m.kind === "equality");
    expect(eqMutant).toMatchObject({
      file: "src/decide.ts",
      line: 6,
      col: 9,
      original: "===",
      replacement: "!==",
    });
  });

  test("handles TSX modules while preserving valid JSX syntax across all generated mutants", () => {
    const tsxSource = [
      `export function StatusBadge({ ready, count }: { ready: boolean; count: number }) {`,
      `  if (!ready || count <= 0) return <span>Idle</span>;`,
      `  return <span data-ready={ready === true}>{count > 1 ? "Many" : "One"}</span>;`,
      `}`,
    ].join("\n");

    const mutants = collectMutants(tsxSource, "src/badge.tsx");
    expect(mutants.length).toBeGreaterThanOrEqual(6);
    for (const mutant of mutants) {
      const mutated = applyMutant(tsxSource, mutant);
      expect(mutated).not.toBe(tsxSource);
      expect(parseAst(mutated, { lang: "tsx" }).type).toBe("Program");
    }
  });

  test("rejects malformed CLI flags and out-of-range values", () => {
    expect(() => parseMutateArgs([])).toThrow("Missing required --target");
    expect(() => parseMutateArgs(["--target", "a.ts", "--unknown"])).toThrow("Unknown option");
    expect(() => parseMutateArgs(["--target", "a.ts", "--test="])).toThrow("Missing value for --test");
    expect(() => parseMutateArgs(["--target", "a.ts", "--min-score="])).toThrow("Invalid --min-score");
    expect(() => parseMutateArgs(["--target", "a.ts", "--min-score", "101"])).toThrow("Invalid --min-score");
    expect(() => parseMutateArgs(["--target", "a.ts", "--timeout-ms", "0"])).toThrow("Invalid --timeout-ms");
    expect(() => parseMutateArgs(["--target", "a.ts", "--limit", "-1"])).toThrow("Invalid integer");
    expect(parseMutateArgs(["--help"]).help).toBe(true);
  });
});

describe("scripts/mutate workspace resolution, sandbox isolation, and live execution", () => {
  test("resolveTargetFiles and inferTestTargets discover source files, package test dirs, and companion tests", () => {
    const dir = createFixtureDir("mutate-resolve-", {
      "package.json": JSON.stringify({ name: "demo", workspaces: ["packages/*"] }),
      "packages/alpha/package.json": JSON.stringify({ name: "@demo/alpha" }),
      "packages/alpha/src/core.ts": "export const ok = true;\n",
      "packages/alpha/src/types.d.ts": "export type X = string;\n",
      "packages/alpha/src/core.test.ts": "export {};\n",
      "packages/alpha/test/core.test.ts": "export {};\n",
      "scripts/tool.ts": "export const flag = false;\n",
      "scripts/tool.test.ts": "export {};\n",
      "scripts/orphan.ts": "export const lonely = true;\n",
    });

    try {
      expect(resolveTargetFiles(dir, "packages/alpha")).toEqual(["packages/alpha/src/core.ts"]);
      expect(inferTestTargets(dir, "packages/alpha")).toEqual(["packages/alpha/test", "packages/alpha/src/core.test.ts"]);
      expect(inferTestTargets(dir, "scripts/tool.ts")).toEqual(["scripts/tool.test.ts"]);
      expect(() => inferTestTargets(dir, "scripts/orphan.ts")).toThrow("Unable to infer test targets");
      expect(() => resolveTargetFiles(dir, "../outside")).toThrow("Path must reside inside workspace root");
      expect(() => resolveTargetFiles(dir, "packages/missing")).toThrow("Target does not exist");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("buildSandbox redirects workspace package symlinks into the sandbox and tolerates dangling symlinks", () => {
    const rootDir = createFixtureDir("mutate-sandbox-root-", {
      "package.json": JSON.stringify({ name: "demo", type: "module", workspaces: ["packages/*"] }),
      "packages/pkg-a/package.json": JSON.stringify({ name: "@demo/pkg-a", main: "./src/index.ts" }),
      "packages/pkg-a/src/index.ts": "export const val = true;\n",
      "packages/pkg-a/test/index.test.ts": "export {};\n",
      "packages/pkg-b/package.json": JSON.stringify({ name: "@demo/pkg-b" }),
      "packages/pkg-b/src/index.ts": "export const b = 1;\n",
    });
    const sandboxDir = mkdtempSync(join(tmpdir(), "mutate-sandbox-dest-"));

    try {
      mkdirSync(join(rootDir, "node_modules", "@demo"), { recursive: true });
      symlinkSync("../../packages/pkg-a", join(rootDir, "node_modules", "@demo", "pkg-a"));
      symlinkSync("../../packages/pkg-b", join(rootDir, "node_modules", "@demo", "pkg-b"));
      symlinkSync("./does-not-exist", join(rootDir, "packages/pkg-a/src/dangling-link"));

      buildSandbox(rootDir, sandboxDir, ["packages/pkg-a/src/index.ts"], ["packages/pkg-a/test"]);

      const realSandbox = realpathSync(sandboxDir);
      const realRoot = realpathSync(rootDir);
      const redirectedA = realpathSync(join(realSandbox, "node_modules", "@demo", "pkg-a"));
      const untouchedB = realpathSync(join(realSandbox, "node_modules", "@demo", "pkg-b"));

      expect(redirectedA).toBe(join(realSandbox, "packages", "pkg-a"));
      expect(untouchedB).toBe(join(realRoot, "packages", "pkg-b"));
      expect(lstatSync(join(realSandbox, "packages/pkg-a/src/index.ts")).isSymbolicLink()).toBe(false);
      expect(existsSync(join(realSandbox, "packages/pkg-a/src/dangling-link"))).toBe(false);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
      rmSync(sandboxDir, { recursive: true, force: true });
    }
  });

  test("runMutationSuite distinguishes killed vs surviving mutants, reports exact locations, and keeps workspace untouched", () => {
    const sourceContent = [
      "export function clampPositive(value: number, allowZero: boolean): number {",
      "  if (value < 0) return 0;",
      "  if (value === 0 && !allowZero) return 1;",
      "  return value;",
      "}",
      "",
      "export function untestedHelper(a: number, b: number): boolean {",
      "  return a === b;",
      "}",
      "",
    ].join("\n");

    const testContent = [
      `import { expect, test } from "vitest";`,
      `import { clampPositive } from "../src/calc.ts";`,
      `test("clampPositive handles negative, zero, and positive inputs", () => {`,
      `  expect(clampPositive(-3, true)).toBe(0);`,
      `  expect(clampPositive(0, true)).toBe(0);`,
      `  expect(clampPositive(0, false)).toBe(1);`,
      `  expect(clampPositive(5, false)).toBe(5);`,
      `});`,
      "",
    ].join("\n");

    const fixtureDir = createFixtureDir("mutate-e2e-", {
      "package.json": JSON.stringify({ name: "fixture-calc", type: "module" }),
      "src/calc.ts": sourceContent,
      "test/calc.test.ts": testContent,
    });

    const beforeTempEntries = new Set(readdirSync(tmpdir()).filter((entry) => entry.startsWith("pol-mutate-")));

    try {
      const dry = runMutationSuite({
        rootDir: fixtureDir,
        target: "src/calc.ts",
        dryRun: true,
      });
      expect(dry.dryRun).toBe(true);
      expect(dry.tested).toBe(0);
      expect(dry.totalDiscovered).toBeGreaterThanOrEqual(7);
      expect(dry.testTargets).toEqual(["test"]);
      expect(formatMutationReport(dry)).toContain("mutate (dry-run): target=src/calc.ts");

      const report = runMutationSuite({
        rootDir: fixtureDir,
        target: "src/calc.ts",
        limit: 0,
        timeoutMs: 15_000,
      });

      expect(report.dryRun).toBe(false);
      expect(report.tested).toBe(report.totalDiscovered);
      expect(report.killed).toBeGreaterThan(0);
      expect(report.survived).toBeGreaterThan(0);
      expect(report.killed + report.timeout + report.survived).toBe(report.tested);
      expect(report.scorePct).toBe(Math.round(((report.killed + report.timeout) / report.tested) * 10_000) / 100);

      const untestedSurvivor = report.survivors.find((s) => s.line === 8 && s.kind === "equality");
      expect(untestedSurvivor).toMatchObject({
        file: "src/calc.ts",
        kind: "equality",
        line: 8,
        col: 12,
        original: "===",
        replacement: "!==",
      });

      const formatted = formatMutationReport(report);
      expect(formatted).toContain("src/calc.ts:8:12 [equality] === -> !==");

      expect(readFileSync(join(fixtureDir, "src/calc.ts"), "utf8")).toBe(sourceContent);
      expect(readdirSync(fixtureDir).sort()).toEqual(["package.json", "src", "test"]);
      expect(readdirSync(join(fixtureDir, "src"))).toEqual(["calc.ts"]);

      const afterTempEntries = readdirSync(tmpdir()).filter((entry) => entry.startsWith("pol-mutate-") && !beforeTempEntries.has(entry));
      expect(afterTempEntries).toEqual([]);
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  }, 60_000);

  test("runMutationSuite fails fast on broken baseline tests and cleans up its temp sandbox", () => {
    const sourceContent = "export const ok = (x: number): boolean => x === 1;\n";
    const fixtureDir = createFixtureDir("mutate-baseline-fail-", {
      "package.json": JSON.stringify({ name: "fixture-fail", type: "module" }),
      "src/mod.ts": sourceContent,
      "test/mod.test.ts": `import { expect, test } from "vitest";\nimport { ok } from "../src/mod.ts";\ntest("fails", () => { expect(ok(2)).toBe(true); });\n`,
    });
    const beforeTempEntries = new Set(readdirSync(tmpdir()).filter((entry) => entry.startsWith("pol-mutate-")));

    try {
      expect(() =>
        runMutationSuite({
          rootDir: fixtureDir,
          target: "src/mod.ts",
          limit: 5,
          timeoutMs: 15_000,
        }),
      ).toThrow("Baseline tests failed before mutation");

      expect(readFileSync(join(fixtureDir, "src/mod.ts"), "utf8")).toBe(sourceContent);
      const leaked = readdirSync(tmpdir()).filter((entry) => entry.startsWith("pol-mutate-") && !beforeTempEntries.has(entry));
      expect(leaked).toEqual([]);
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  }, 30_000);

  test("CLI supports --help and --dry-run --json against a real workspace module", () => {
    const helpRes = spawnSync(process.execPath, [join(WORKTREE_ROOT, "scripts/mutate.ts"), "--help"], {
      cwd: WORKTREE_ROOT,
      encoding: "utf8",
    });
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain("Usage: node scripts/mutate.ts --target <file-or-dir>");

    const jsonRes = spawnSync(
      process.execPath,
      [join(WORKTREE_ROOT, "scripts/mutate.ts"), "--target", "scripts/ast.ts", "--dry-run", "--json"],
      {
        cwd: WORKTREE_ROOT,
        encoding: "utf8",
      },
    );
    expect(jsonRes.status).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as { dryRun: boolean; target: string; totalDiscovered: number; testTargets: string[] };
    expect(parsed.dryRun).toBe(true);
    expect(parsed.target).toBe("scripts/ast.ts");
    expect(parsed.totalDiscovered).toBeGreaterThan(50);
    expect(parsed.testTargets).toEqual(["scripts/ast.test.ts"]);
  });
});
