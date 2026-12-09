import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type AstNode, lineColOf, memberPropName, parseModule, unwrapExpr } from "./ast.ts";

export type MutantKind = "equality" | "relational" | "logical" | "boolean" | "unary-not" | "branch-guard";

export type MutantOutcomeStatus = "killed" | "timeout" | "survived";

export interface Mutant {
  readonly id: string;
  readonly kind: MutantKind;
  readonly line: number;
  readonly col: number;
  readonly start: number;
  readonly end: number;
  readonly original: string;
  readonly replacement: string;
  readonly file?: string;
}

export interface SurvivedMutant {
  readonly file: string;
  readonly id: string;
  readonly kind: MutantKind;
  readonly line: number;
  readonly col: number;
  readonly original: string;
  readonly replacement: string;
}

export interface MutateArgs {
  readonly help: boolean;
  readonly target: string;
  readonly tests: readonly string[];
  readonly limit: number;
  readonly seed: number;
  readonly minScore: number;
  readonly timeoutMs: number;
  readonly dryRun: boolean;
  readonly json: boolean;
}

export interface MutationSuiteOptions {
  readonly rootDir: string;
  readonly target: string;
  readonly tests?: readonly string[];
  readonly limit?: number;
  readonly seed?: number;
  readonly timeoutMs?: number;
  readonly dryRun?: boolean;
}

export interface MutationReport {
  readonly target: string;
  readonly testTargets: readonly string[];
  readonly totalDiscovered: number;
  readonly tested: number;
  readonly killed: number;
  readonly timeout: number;
  readonly survived: number;
  readonly scorePct: number;
  readonly survivors: readonly SurvivedMutant[];
  readonly dryRun: boolean;
}

const DEFAULT_LIMIT = 25;
const DEFAULT_SEED = 1;
const DEFAULT_MIN_SCORE = 0;
const DEFAULT_TIMEOUT_MS = 15_000;
const BASELINE_MIN_TIMEOUT_MS = 30_000;
const REPO_ROOT = join(import.meta.dirname, "..");

const EQUALITY_SWAPS: Readonly<Record<string, string>> = {
  "===": "!==",
  "!==": "===",
  "==": "!=",
  "!=": "==",
};

const RELATIONAL_SWAPS: Readonly<Record<string, string>> = {
  "<": "<=",
  "<=": "<",
  ">": ">=",
  ">=": ">",
};

const LOGICAL_SWAPS: Readonly<Record<string, string>> = {
  "&&": "||",
  "||": "&&",
};

const STANDARD_ERROR_CONSTRUCTORS = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "URIError", "EvalError"]);

const SKIPPED_AST_KEYS = new Set([
  "type",
  "start",
  "end",
  "loc",
  "range",
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "implements",
]);

const SKIPPED_SCAN_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  ".worktrees",
  ".delta",
  ".claude",
  "test",
  "__tests__",
  "fixtures",
  "screens",
]);

const ROOT_CONFIG_FILES = ["package.json", "tsconfig.json", "vitest.config.ts", "vitest.config.mts", "vitest.config.js"] as const;
const VITEST_CONFIG_FILES = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js"] as const;
const SANDBOX_VITEST_CONFIG = ".__mutate_vitest_config__.mjs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isAstNode(value: unknown): value is AstNode {
  return isRecord(value) && typeof value.type === "string" && typeof value.start === "number" && typeof value.end === "number";
}

function toPosixPath(pathValue: string): string {
  return pathValue.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function isTestFilePath(relPath: string): boolean {
  return /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs)$/.test(relPath);
}

function isSourceFilePath(relPath: string): boolean {
  return /\.(?:ts|tsx)$/.test(relPath) && !relPath.endsWith(".d.ts") && !isTestFilePath(relPath);
}

function findOperatorSpan(
  source: string,
  from: number,
  to: number,
  operator: string,
): { readonly start: number; readonly end: number } | undefined {
  let pos = from;
  while (pos < to) {
    const ch = source.charCodeAt(pos);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 41) {
      pos += 1;
      continue;
    }
    if (ch === 47 && pos + 1 < to) {
      const next = source.charCodeAt(pos + 1);
      if (next === 47) {
        pos += 2;
        while (pos < to && source.charCodeAt(pos) !== 10) pos += 1;
        continue;
      }
      if (next === 42) {
        pos += 2;
        while (pos + 1 < to && !(source.charCodeAt(pos) === 42 && source.charCodeAt(pos + 1) === 47)) pos += 1;
        pos += 2;
        continue;
      }
    }
    if (source.slice(pos, pos + operator.length) === operator) {
      return { start: pos, end: pos + operator.length };
    }
    pos += 1;
  }
  return undefined;
}

function isConsoleCall(callNode: AstNode): boolean {
  const callee = unwrapExpr(callNode.callee);
  if (callee?.type !== "MemberExpression") return false;
  const obj = unwrapExpr(callee.object);
  if (!obj) return false;
  if (obj.type === "Identifier" && obj.name === "console") return true;
  if (obj.type === "MemberExpression") {
    const root = unwrapExpr(obj.object);
    if (root?.type === "Identifier" && (root.name === "globalThis" || root.name === "window") && memberPropName(obj) === "console") {
      return true;
    }
  }
  return false;
}

function calleeIdentifierName(calleeRaw: unknown): string | undefined {
  const callee = unwrapExpr(calleeRaw);
  if (!callee) return undefined;
  if (callee.type === "Identifier" && typeof callee.name === "string") return callee.name;
  if (callee.type === "MemberExpression") return memberPropName(callee);
  return undefined;
}

function isStringMessageExpr(exprRaw: unknown): boolean {
  const expr = unwrapExpr(exprRaw);
  if (!expr) return false;
  if (expr.type === "Literal" && typeof expr.value === "string") return true;
  if (expr.type === "TemplateLiteral") return true;
  if (expr.type === "BinaryExpression" && expr.operator === "+") {
    return isStringMessageExpr(expr.left) || isStringMessageExpr(expr.right);
  }
  if (expr.type === "ConditionalExpression") {
    return isStringMessageExpr(expr.consequent) || isStringMessageExpr(expr.alternate);
  }
  return false;
}

function canParseMutated(mutated: string, filePath?: string): boolean {
  const probePath =
    filePath !== undefined
      ? filePath.endsWith(".tsx") || filePath.endsWith(".jsx")
        ? "__mutant_probe__.tsx"
        : "__mutant_probe__.ts"
      : undefined;
  try {
    parseModule(mutated, probePath);
    return true;
  } catch {
    return false;
  }
}

export function applyMutant(source: string, mutant: Pick<Mutant, "start" | "end" | "replacement">): string {
  return `${source.slice(0, mutant.start)}${mutant.replacement}${source.slice(mutant.end)}`;
}

interface RawCandidate {
  readonly kind: MutantKind;
  readonly start: number;
  readonly end: number;
  readonly original: string;
  readonly replacement: string;
}

export function collectMutants(source: string, filePath?: string): Mutant[] {
  const program = parseModule(source, filePath);
  const candidates: RawCandidate[] = [];

  const pushCandidate = (candidate: RawCandidate): void => {
    if (candidate.start < 0 || candidate.end > source.length || candidate.start >= candidate.end) return;
    if (candidate.original === candidate.replacement) return;
    const mutated = applyMutant(source, candidate);
    if (mutated === source) return;
    if (!canParseMutated(mutated, filePath)) return;
    candidates.push(candidate);
  };

  const visitRuntime = (node: AstNode): void => {
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "TSImportEqualsDeclaration" ||
      node.type === "TSExportAssignment" ||
      node.type === "TSNamespaceExportDeclaration"
    ) {
      return;
    }

    if (node.declare === true) return;

    if (node.type === "ExportNamedDeclaration") {
      if (node.exportKind === "type") return;
      if (isAstNode(node.declaration)) visitRuntime(node.declaration);
      return;
    }

    if (node.type.startsWith("TS")) {
      if (
        node.type === "TSAsExpression" ||
        node.type === "TSSatisfiesExpression" ||
        node.type === "TSNonNullExpression" ||
        node.type === "TSTypeAssertion" ||
        node.type === "TSInstantiationExpression"
      ) {
        if (isAstNode(node.expression)) visitRuntime(node.expression);
      } else if (node.type === "TSParameterProperty") {
        if (isAstNode(node.parameter)) visitRuntime(node.parameter);
      }
      return;
    }

    if (node.type === "CallExpression" && isConsoleCall(node)) {
      return;
    }

    if (node.type === "NewExpression" || node.type === "CallExpression") {
      const errName = calleeIdentifierName(node.callee);
      if (errName?.endsWith("Error")) {
        if (isAstNode(node.callee)) visitRuntime(node.callee);
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        for (let idx = 0; idx < args.length; idx++) {
          const arg: unknown = args[idx];
          if (!isAstNode(arg)) continue;
          if (STANDARD_ERROR_CONSTRUCTORS.has(errName) && idx === 0) continue;
          if (errName === "AggregateError" && idx === 1) continue;
          if (isStringMessageExpr(arg)) continue;
          visitRuntime(arg);
        }
        return;
      }
    }

    if (node.type === "BinaryExpression" && typeof node.operator === "string" && isAstNode(node.left) && isAstNode(node.right)) {
      const eqSwap = EQUALITY_SWAPS[node.operator];
      const relSwap = RELATIONAL_SWAPS[node.operator];
      const replacement = eqSwap ?? relSwap;
      const kind: MutantKind | undefined = eqSwap !== undefined ? "equality" : relSwap !== undefined ? "relational" : undefined;
      if (replacement !== undefined && kind !== undefined) {
        const span = findOperatorSpan(source, node.left.end, node.right.start, node.operator);
        if (span !== undefined) {
          pushCandidate({
            kind,
            start: span.start,
            end: span.end,
            original: source.slice(span.start, span.end),
            replacement,
          });
        }
      }
    } else if (node.type === "LogicalExpression" && typeof node.operator === "string" && isAstNode(node.left) && isAstNode(node.right)) {
      const replacement = LOGICAL_SWAPS[node.operator];
      if (replacement !== undefined) {
        const span = findOperatorSpan(source, node.left.end, node.right.start, node.operator);
        if (span !== undefined) {
          pushCandidate({
            kind: "logical",
            start: span.start,
            end: span.end,
            original: source.slice(span.start, span.end),
            replacement,
          });
        }
      }
    } else if (node.type === "Literal" && typeof node.value === "boolean") {
      pushCandidate({
        kind: "boolean",
        start: node.start,
        end: node.end,
        original: source.slice(node.start, node.end),
        replacement: node.value ? "false" : "true",
      });
    } else if (node.type === "UnaryExpression" && node.operator === "!" && isAstNode(node.argument)) {
      const argSlice = source.slice(node.argument.start, node.argument.end);
      pushCandidate({
        kind: "unary-not",
        start: node.start,
        end: node.end,
        original: source.slice(node.start, node.end),
        replacement: `(${argSlice})`,
      });
    } else if (node.type === "IfStatement" && isAstNode(node.test)) {
      const innerTest = unwrapExpr(node.test);
      const isBooleanLiteral = innerTest?.type === "Literal" && typeof innerTest.value === "boolean";
      if (!isBooleanLiteral) {
        pushCandidate({
          kind: "branch-guard",
          start: node.test.start,
          end: node.test.end,
          original: source.slice(node.test.start, node.test.end),
          replacement: "false",
        });
      }
    }

    for (const key in node) {
      if (SKIPPED_AST_KEYS.has(key)) continue;
      if (
        key === "key" &&
        (node.type === "Property" ||
          node.type === "PropertyDefinition" ||
          node.type === "MethodDefinition" ||
          node.type === "AccessorProperty") &&
        node.computed !== true
      ) {
        continue;
      }
      if (key === "property" && node.type === "MemberExpression" && node.computed !== true) {
        continue;
      }
      if (key === "label" && (node.type === "LabeledStatement" || node.type === "BreakStatement" || node.type === "ContinueStatement")) {
        continue;
      }
      if ((key === "meta" || key === "property") && node.type === "MetaProperty") {
        continue;
      }
      const child = node[key];
      if (child === null || child === undefined || typeof child !== "object") continue;
      if (Array.isArray(child)) {
        for (let i = 0; i < child.length; i++) {
          const item: unknown = child[i];
          if (isAstNode(item)) visitRuntime(item);
        }
      } else if (isAstNode(child)) {
        visitRuntime(child);
      }
    }
  };

  visitRuntime(program);

  candidates.sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind));

  const seenIds = new Set<string>();
  return candidates.map((candidate) => {
    const { line, col } = lineColOf(source, candidate.start);
    const baseId = filePath !== undefined ? `${filePath}:${candidate.kind}:${line}:${col}` : `${candidate.kind}:${line}:${col}`;
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}#${suffix}`;
      suffix += 1;
    }
    seenIds.add(id);
    if (filePath !== undefined) {
      return {
        id,
        kind: candidate.kind,
        line,
        col,
        start: candidate.start,
        end: candidate.end,
        original: candidate.original,
        replacement: candidate.replacement,
        file: filePath,
      };
    }
    return {
      id,
      kind: candidate.kind,
      line,
      col,
      start: candidate.start,
      end: candidate.end,
      original: candidate.original,
      replacement: candidate.replacement,
    };
  });
}

export function sampleMutants<T>(mutants: readonly T[], limit: number, seed: number): T[] {
  if (limit <= 0 || mutants.length <= limit) return [...mutants];
  let state = seed | 0;
  if (state === 0) state = 0x6d2b79f5;
  const nextUint32 = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
  const indices = Array.from({ length: mutants.length }, (_, idx) => idx);
  for (let i = 0; i < limit; i++) {
    const j = i + (nextUint32() % (indices.length - i));
    const atI = indices[i];
    const atJ = indices[j];
    if (atI !== undefined && atJ !== undefined) {
      indices[i] = atJ;
      indices[j] = atI;
    }
  }
  const picked = indices.slice(0, limit).sort((a, b) => a - b);
  const out: T[] = [];
  for (const idx of picked) {
    const item = mutants[idx];
    if (item !== undefined) out.push(item);
  }
  return out;
}

function parseNonNegativeInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid integer for ${flagName}: ${raw}`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid non-negative integer for ${flagName}: ${raw}`);
  }
  return parsed;
}

function parseSignedInt(raw: string, flagName: string): number {
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Invalid integer for ${flagName}: ${raw}`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid integer for ${flagName}: ${raw}`);
  }
  return parsed;
}

export function parseMutateArgs(argv: readonly string[]): MutateArgs {
  let help = false;
  let target = "";
  const tests: string[] = [];
  let limit = DEFAULT_LIMIT;
  let seed = DEFAULT_SEED;
  let minScore = DEFAULT_MIN_SCORE;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let dryRun = false;
  let json = false;

  const readFlagValue = (flag: string, index: number): { readonly value: string; readonly nextIndex: number } => {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return { value: next, nextIndex: index + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--target") {
      const { value, nextIndex } = readFlagValue("--target", i);
      target = toPosixPath(value);
      i = nextIndex;
    } else if (arg.startsWith("--target=")) {
      target = toPosixPath(arg.slice("--target=".length));
    } else if (arg === "--test") {
      const { value, nextIndex } = readFlagValue("--test", i);
      tests.push(toPosixPath(value));
      i = nextIndex;
    } else if (arg.startsWith("--test=")) {
      const raw = toPosixPath(arg.slice("--test=".length));
      if (raw === "") throw new Error("Missing value for --test");
      tests.push(raw);
    } else if (arg === "--limit") {
      const { value, nextIndex } = readFlagValue("--limit", i);
      limit = parseNonNegativeInt(value, "--limit");
      i = nextIndex;
    } else if (arg.startsWith("--limit=")) {
      limit = parseNonNegativeInt(arg.slice("--limit=".length), "--limit");
    } else if (arg === "--seed") {
      const { value, nextIndex } = readFlagValue("--seed", i);
      seed = parseSignedInt(value, "--seed");
      i = nextIndex;
    } else if (arg.startsWith("--seed=")) {
      seed = parseSignedInt(arg.slice("--seed=".length), "--seed");
    } else if (arg === "--min-score") {
      const { value, nextIndex } = readFlagValue("--min-score", i);
      minScore = value.trim() === "" ? Number.NaN : Number(value);
      if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) {
        throw new Error(`Invalid --min-score (expected 0..100): ${value}`);
      }
      i = nextIndex;
    } else if (arg.startsWith("--min-score=")) {
      const raw = arg.slice("--min-score=".length);
      minScore = raw.trim() === "" ? Number.NaN : Number(raw);
      if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) {
        throw new Error(`Invalid --min-score (expected 0..100): ${raw}`);
      }
    } else if (arg === "--timeout-ms") {
      const { value, nextIndex } = readFlagValue("--timeout-ms", i);
      timeoutMs = parseNonNegativeInt(value, "--timeout-ms");
      if (timeoutMs <= 0) throw new Error(`Invalid --timeout-ms (expected > 0): ${value}`);
      i = nextIndex;
    } else if (arg.startsWith("--timeout-ms=")) {
      const raw = arg.slice("--timeout-ms=".length);
      timeoutMs = parseNonNegativeInt(raw, "--timeout-ms");
      if (timeoutMs <= 0) throw new Error(`Invalid --timeout-ms (expected > 0): ${raw}`);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!help && target === "") {
    throw new Error("Missing required --target <file-or-dir>");
  }

  return {
    help,
    target,
    tests,
    limit,
    seed,
    minScore,
    timeoutMs,
    dryRun,
    json,
  };
}

function normalizeRelativeToRoot(rootDir: string, inputPath: string): string {
  const absRoot = resolve(rootDir);
  const absTarget = isAbsolute(inputPath) ? resolve(inputPath) : resolve(absRoot, inputPath);
  const rel = toPosixPath(relative(absRoot, absTarget));
  if (rel === "" || rel.startsWith("..")) {
    throw new Error(`Path must reside inside workspace root: ${inputPath}`);
  }
  return rel;
}

export function resolveTargetFiles(rootDir: string, target: string): string[] {
  const relTarget = normalizeRelativeToRoot(rootDir, target);
  const fullTarget = join(rootDir, relTarget);
  const stat = statSync(fullTarget, { throwIfNoEntry: false });
  if (!stat) {
    throw new Error(`Target does not exist: ${relTarget}`);
  }
  if (stat.isFile()) {
    return [relTarget];
  }
  if (!stat.isDirectory()) {
    throw new Error(`Target is neither a file nor a directory: ${relTarget}`);
  }
  const files: string[] = [];
  const walk = (relDir: string): void => {
    const entries = readdirSync(join(rootDir, relDir)).sort();
    for (const entry of entries) {
      if (SKIPPED_SCAN_DIRS.has(entry)) continue;
      const childRel = `${relDir}/${entry}`;
      const childStat = statSync(join(rootDir, childRel), { throwIfNoEntry: false });
      if (!childStat) continue;
      if (childStat.isDirectory()) {
        walk(childRel);
      } else if (childStat.isFile() && isSourceFilePath(childRel)) {
        files.push(childRel);
      }
    }
  };
  walk(relTarget);
  return files.sort();
}

function findOwningPackageDir(rootDir: string, relPath: string): string | undefined {
  let cur = toPosixPath(dirname(relPath));
  while (cur !== "" && cur !== ".") {
    if (statSync(join(rootDir, cur, "package.json"), { throwIfNoEntry: false })?.isFile()) {
      return cur;
    }
    const parent = toPosixPath(dirname(cur));
    if (parent === cur) break;
    cur = parent;
  }
  return undefined;
}

function directoryHasTestFiles(dirPath: string): boolean {
  const stat = statSync(dirPath, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return false;
  for (const entry of readdirSync(dirPath)) {
    const child = join(dirPath, entry);
    const childStat = statSync(child, { throwIfNoEntry: false });
    if (!childStat) continue;
    if (childStat.isFile() && isTestFilePath(entry)) return true;
    if (childStat.isDirectory() && entry !== "node_modules" && directoryHasTestFiles(child)) return true;
  }
  return false;
}

function rootHasWorkspaces(rootDir: string): boolean {
  const pkgJsonPath = join(rootDir, "package.json");
  if (!statSync(pkgJsonPath, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    const parsed: unknown = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    return isRecord(parsed) && Array.isArray(parsed.workspaces);
  } catch {
    return false;
  }
}

function companionTestCandidates(relFile: string): string[] {
  const match = /^(.+)\.(?:ts|tsx|js|jsx|mjs)$/.exec(relFile);
  const stem = match?.[1];
  if (stem === undefined) return [];
  return [`${stem}.test.ts`, `${stem}.test.tsx`, `${stem}.spec.ts`, `${stem}.spec.tsx`];
}

export function inferTestTargets(rootDir: string, target: string, targetFiles?: readonly string[]): string[] {
  const files = targetFiles ?? resolveTargetFiles(rootDir, target);
  const testDirs = new Set<string>();
  const directCompanions = new Set<string>();
  const isMonorepo = rootHasWorkspaces(rootDir);

  const inspectRelPath = (relPath: string): void => {
    if (isTestFilePath(relPath) && statSync(join(rootDir, relPath), { throwIfNoEntry: false })?.isFile()) {
      directCompanions.add(relPath);
      return;
    }
    for (const candidate of companionTestCandidates(relPath)) {
      if (statSync(join(rootDir, candidate), { throwIfNoEntry: false })?.isFile()) {
        directCompanions.add(candidate);
      }
    }
    const owningPkg = findOwningPackageDir(rootDir, relPath);
    if (owningPkg !== undefined) {
      const pkgTestDir = `${owningPkg}/test`;
      if (directoryHasTestFiles(join(rootDir, pkgTestDir))) {
        testDirs.add(pkgTestDir);
      }
    } else if (!isMonorepo && !relPath.startsWith("scripts/") && directoryHasTestFiles(join(rootDir, "test"))) {
      testDirs.add("test");
    }
  };

  if (files.length === 0) {
    const relTarget = normalizeRelativeToRoot(rootDir, target);
    const pkgTestDir = `${relTarget}/test`;
    if (directoryHasTestFiles(join(rootDir, pkgTestDir))) {
      testDirs.add(pkgTestDir);
    } else {
      inspectRelPath(relTarget);
    }
  } else {
    for (const file of files) inspectRelPath(file);
  }

  const dirs = [...testDirs].sort();
  const companions = [...directCompanions].filter((file) => !dirs.some((dir) => file.startsWith(`${dir}/`))).sort();
  const combined = [...dirs, ...companions];
  if (combined.length === 0) {
    throw new Error(`Unable to infer test targets for ${target}; pass --test <path>`);
  }
  return combined;
}

function copyTreeFiltered(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    if (entry === "node_modules" || entry === ".git" || entry === ".worktrees" || entry === ".delta") continue;
    const srcChild = join(srcDir, entry);
    const destChild = join(destDir, entry);
    const lst = lstatSync(srcChild);
    if (lst.isDirectory()) {
      copyTreeFiltered(srcChild, destChild);
    } else if (lst.isFile()) {
      copyFileSync(srcChild, destChild);
    } else if (lst.isSymbolicLink()) {
      let real: string;
      try {
        real = realpathSync(srcChild);
      } catch {
        continue;
      }
      const rStat = statSync(real, { throwIfNoEntry: false });
      if (rStat?.isDirectory()) copyTreeFiltered(real, destChild);
      else if (rStat?.isFile()) copyFileSync(real, destChild);
    }
  }
}

function computeCopyUnit(rootDir: string, relPath: string): string {
  const owningPkg = findOwningPackageDir(rootDir, relPath);
  if (owningPkg !== undefined) return owningPkg;
  const slashIdx = relPath.indexOf("/");
  if (slashIdx > 0) return relPath.slice(0, slashIdx);
  return relPath;
}

function safeRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

function assertWritableSandboxFile(realSandbox: string, sandboxFile: string): void {
  const lst = lstatSync(sandboxFile, { throwIfNoEntry: false });
  if (lst?.isSymbolicLink()) {
    throw new Error(`Refusing to mutate symlink inside sandbox: ${sandboxFile}`);
  }
  const realParent = safeRealpath(dirname(sandboxFile));
  if (realParent !== realSandbox && !realParent.startsWith(`${realSandbox}${sep}`)) {
    throw new Error(`Refusing to mutate path outside sandbox: ${sandboxFile}`);
  }
}

function writeSandboxVitestConfig(realRoot: string, realSandbox: string): string {
  const realRepoRoot = safeRealpath(REPO_ROOT);
  const allowDirs = [...new Set([realSandbox, realRoot, realRepoRoot])];
  const baseConfig = VITEST_CONFIG_FILES.find((cfg) => statSync(join(realSandbox, cfg), { throwIfNoEntry: false })?.isFile());
  const configPath = join(realSandbox, SANDBOX_VITEST_CONFIG);
  const content =
    baseConfig !== undefined
      ? [
          `import { mergeConfig } from "vitest/config";`,
          `import base from "./${baseConfig}";`,
          `const allow = ${JSON.stringify(allowDirs)};`,
          `export default async (env) => {`,
          `  const resolved = typeof base === "function" ? await base(env) : await base;`,
          `  const prevAllow = resolved?.server?.fs?.allow ?? [];`,
          `  return mergeConfig(resolved ?? {}, { server: { fs: { allow: [...new Set([...prevAllow, ...allow])] } } });`,
          `};`,
          "",
        ].join("\n")
      : `export default { server: { fs: { allow: ${JSON.stringify(allowDirs)} } } };\n`;
  writeFileSync(configPath, content, "utf8");
  return configPath;
}

function resolveCopiedRedirect(
  realRoot: string,
  realSandbox: string,
  entryPath: string,
  copiedUnits: ReadonlySet<string>,
): string | undefined {
  const lst = lstatSync(entryPath, { throwIfNoEntry: false });
  if (!lst?.isSymbolicLink()) return undefined;
  let realTarget: string;
  try {
    realTarget = realpathSync(entryPath);
  } catch {
    return undefined;
  }
  const rel = toPosixPath(relative(realRoot, realTarget));
  if (rel === "" || rel.startsWith("..")) return undefined;
  for (const unit of copiedUnits) {
    if (rel === unit || rel.startsWith(`${unit}/`)) {
      return join(realSandbox, rel);
    }
  }
  return undefined;
}

function materializeNodeModules(realRoot: string, sourceNodeModules: string, realSandbox: string, copiedUnits: ReadonlySet<string>): void {
  const destNodeModules = join(realSandbox, "node_modules");
  mkdirSync(destNodeModules, { recursive: true });
  for (const entry of readdirSync(sourceNodeModules)) {
    if (entry === ".cache" || entry === ".vite") continue;
    const srcEntry = join(sourceNodeModules, entry);
    const destEntry = join(destNodeModules, entry);
    if (entry.startsWith("@") && statSync(srcEntry, { throwIfNoEntry: false })?.isDirectory()) {
      const subEntries = readdirSync(srcEntry);
      const redirects = new Map<string, string>();
      for (const sub of subEntries) {
        const redirect = resolveCopiedRedirect(realRoot, realSandbox, join(srcEntry, sub), copiedUnits);
        if (redirect !== undefined) redirects.set(sub, redirect);
      }
      if (redirects.size === 0) {
        symlinkSync(srcEntry, destEntry);
      } else {
        mkdirSync(destEntry, { recursive: true });
        for (const sub of subEntries) {
          const redirected = redirects.get(sub);
          symlinkSync(redirected ?? join(srcEntry, sub), join(destEntry, sub));
        }
      }
      continue;
    }
    const redirect = resolveCopiedRedirect(realRoot, realSandbox, srcEntry, copiedUnits);
    symlinkSync(redirect ?? srcEntry, destEntry);
  }
}

export function buildSandbox(rootDir: string, sandboxDir: string, targetFiles: readonly string[], testTargets: readonly string[]): void {
  const absRoot = resolve(rootDir);
  const realRoot = safeRealpath(absRoot);
  mkdirSync(sandboxDir, { recursive: true });
  const realSandbox = safeRealpath(sandboxDir);
  const copyRoots = new Set<string>();
  const copiedUnits = new Set<string>();

  for (const cfg of ROOT_CONFIG_FILES) {
    if (statSync(join(realRoot, cfg), { throwIfNoEntry: false })?.isFile()) {
      copyRoots.add(cfg);
    }
  }
  for (const file of targetFiles) {
    const unit = computeCopyUnit(realRoot, file);
    copyRoots.add(unit);
    copiedUnits.add(unit);
  }
  for (const testTarget of testTargets) {
    const unit = computeCopyUnit(realRoot, testTarget);
    copyRoots.add(unit);
    copiedUnits.add(unit);
  }

  const materializeDir = (relDir: string): void => {
    const absDir = relDir === "" ? realRoot : join(realRoot, relDir);
    const destDir = relDir === "" ? realSandbox : join(realSandbox, relDir);
    mkdirSync(destDir, { recursive: true });
    for (const entry of readdirSync(absDir)) {
      if (entry === ".git" || entry === ".worktrees" || entry === ".delta" || entry === ".claude") continue;
      if (relDir === "" && entry === "node_modules") continue;
      const childRel = relDir === "" ? entry : `${relDir}/${entry}`;
      const srcChild = join(realRoot, childRel);
      const destChild = join(realSandbox, childRel);
      if (copyRoots.has(childRel)) {
        const st = statSync(srcChild, { throwIfNoEntry: false });
        if (st?.isDirectory()) copyTreeFiltered(srcChild, destChild);
        else if (st?.isFile()) {
          mkdirSync(dirname(destChild), { recursive: true });
          copyFileSync(srcChild, destChild);
        }
      } else if ([...copyRoots].some((c) => c.startsWith(`${childRel}/`))) {
        materializeDir(childRel);
      } else {
        symlinkSync(srcChild, destChild);
      }
    }
  };

  materializeDir("");

  const rootNodeModules = join(realRoot, "node_modules");
  const fallbackNodeModules = join(REPO_ROOT, "node_modules");
  if (statSync(rootNodeModules, { throwIfNoEntry: false })?.isDirectory()) {
    materializeNodeModules(realRoot, rootNodeModules, realSandbox, copiedUnits);
  } else if (statSync(fallbackNodeModules, { throwIfNoEntry: false })?.isDirectory()) {
    materializeNodeModules(realRoot, fallbackNodeModules, realSandbox, copiedUnits);
  }
}

function resolveVitestBin(sandboxDir: string, rootDir: string): string {
  const candidates = [
    join(sandboxDir, "node_modules", ".bin", "vitest"),
    join(rootDir, "node_modules", ".bin", "vitest"),
    join(REPO_ROOT, "node_modules", ".bin", "vitest"),
  ];
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  throw new Error("Unable to locate node_modules/.bin/vitest");
}

function isTimeoutError(err: unknown): boolean {
  return isRecord(err) && err.code === "ETIMEDOUT";
}

function runVitestInSandbox(
  vitestBin: string,
  sandboxDir: string,
  configPath: string,
  testTargets: readonly string[],
  timeoutMs: number,
): { readonly status: MutantOutcomeStatus; readonly output: string } {
  const { CI: _ci, VITEST: _vitest, VITEST_WORKER_ID: _workerId, VITEST_POOL_ID: _poolId, ...baseEnv } = process.env;
  const res = spawnSync(vitestBin, ["run", "--root", sandboxDir, "--config", configPath, ...testTargets, "--bail=1", "--reporter=dot"], {
    cwd: sandboxDir,
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    encoding: "utf8",
    env: { ...baseEnv, NO_COLOR: "1" },
  });
  const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  if (isTimeoutError(res.error)) {
    return { status: "timeout", output };
  }
  if (res.status === 0 && res.error === undefined) {
    return { status: "survived", output };
  }
  return { status: "killed", output };
}

export function runMutationSuite(options: MutationSuiteOptions): MutationReport {
  const absRoot = resolve(options.rootDir);
  const relTarget = normalizeRelativeToRoot(absRoot, options.target);
  const limit = options.limit ?? DEFAULT_LIMIT;
  const seed = options.seed ?? DEFAULT_SEED;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const dryRun = options.dryRun ?? false;

  const targetFiles = resolveTargetFiles(absRoot, relTarget);
  const resolvedTests =
    options.tests && options.tests.length > 0
      ? options.tests.map((t) => normalizeRelativeToRoot(absRoot, t))
      : inferTestTargets(absRoot, relTarget, targetFiles);

  for (const testPath of resolvedTests) {
    if (!existsSync(join(absRoot, testPath))) {
      throw new Error(`Test target does not exist: ${testPath}`);
    }
  }

  const originalSources = new Map<string, string>();
  const allMutants: (Mutant & { readonly file: string })[] = [];

  for (const relFile of targetFiles) {
    const source = readFileSync(join(absRoot, relFile), "utf8");
    originalSources.set(relFile, source);
    for (const mutant of collectMutants(source, relFile)) {
      allMutants.push({ ...mutant, file: relFile });
    }
  }

  const selected = sampleMutants(allMutants, limit, seed);

  if (dryRun) {
    return {
      target: relTarget,
      testTargets: resolvedTests,
      totalDiscovered: allMutants.length,
      tested: 0,
      killed: 0,
      timeout: 0,
      survived: 0,
      scorePct: 100,
      survivors: [],
      dryRun: true,
    };
  }

  const sandboxDir = safeRealpath(mkdtempSync(join(tmpdir(), "pol-mutate-")));
  const realRoot = safeRealpath(absRoot);
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    rmSync(sandboxDir, { recursive: true, force: true });
  };
  const onSigInt = (): void => {
    cleanup();
    process.exit(130);
  };
  const onSigTerm = (): void => {
    cleanup();
    process.exit(143);
  };
  process.once("SIGINT", onSigInt);
  process.once("SIGTERM", onSigTerm);

  try {
    buildSandbox(realRoot, sandboxDir, targetFiles, resolvedTests);
    const configPath = writeSandboxVitestConfig(realRoot, sandboxDir);
    const vitestBin = resolveVitestBin(sandboxDir, realRoot);

    const baseline = runVitestInSandbox(vitestBin, sandboxDir, configPath, resolvedTests, Math.max(timeoutMs, BASELINE_MIN_TIMEOUT_MS));
    if (baseline.status !== "survived") {
      const tail = baseline.output.slice(-1200);
      throw new Error(`Baseline tests failed before mutation (${baseline.status})${tail ? `:\n${tail}` : ""}`);
    }

    let killed = 0;
    let timeout = 0;
    let survived = 0;
    const survivors: SurvivedMutant[] = [];

    for (const mutant of selected) {
      const originalSource = originalSources.get(mutant.file);
      if (originalSource === undefined) continue;
      const sandboxFile = join(sandboxDir, mutant.file);
      assertWritableSandboxFile(sandboxDir, sandboxFile);
      try {
        writeFileSync(sandboxFile, applyMutant(originalSource, mutant), "utf8");
        const outcome = runVitestInSandbox(vitestBin, sandboxDir, configPath, resolvedTests, timeoutMs);
        if (outcome.status === "killed") {
          killed += 1;
        } else if (outcome.status === "timeout") {
          timeout += 1;
        } else {
          survived += 1;
          survivors.push({
            file: mutant.file,
            id: mutant.id,
            kind: mutant.kind,
            line: mutant.line,
            col: mutant.col,
            original: mutant.original,
            replacement: mutant.replacement,
          });
        }
      } finally {
        writeFileSync(sandboxFile, originalSource, "utf8");
      }
    }

    const tested = selected.length;
    const scorePct = tested === 0 ? 100 : Math.round(((killed + timeout) / tested) * 10_000) / 100;

    return {
      target: relTarget,
      testTargets: resolvedTests,
      totalDiscovered: allMutants.length,
      tested,
      killed,
      timeout,
      survived,
      scorePct,
      survivors,
      dryRun: false,
    };
  } finally {
    process.removeListener("SIGINT", onSigInt);
    process.removeListener("SIGTERM", onSigTerm);
    cleanup();
  }
}

function compactSnippet(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function formatMutationReport(report: MutationReport): string {
  if (report.dryRun) {
    return `mutate (dry-run): target=${report.target} tests=${report.testTargets.join(",")} discovered=${report.totalDiscovered}`;
  }
  const header = `mutate: target=${report.target} tests=${report.testTargets.join(",")} discovered=${report.totalDiscovered} tested=${report.tested} killed=${report.killed} timeout=${report.timeout} survived=${report.survived} score=${report.scorePct}%`;
  if (report.survivors.length === 0) return header;
  const lines = [header];
  for (const s of report.survivors) {
    lines.push(`${s.file}:${s.line}:${s.col} [${s.kind}] ${compactSnippet(s.original)} -> ${compactSnippet(s.replacement)}`);
  }
  return lines.join("\n");
}

export function usageText(): string {
  return [
    "Usage: node scripts/mutate.ts --target <file-or-dir> [options]",
    "",
    "Options:",
    "  --target <file-or-dir>  Source file or directory to mutate (required)",
    "  --test <path>           Test file or directory to execute (repeatable; auto-inferred when omitted)",
    "  --limit <n>             Max mutants to test; 0 runs all (default: 25)",
    "  --seed <n>              Deterministic xorshift sampling seed (default: 1)",
    "  --min-score <0..100>    Minimum passing mutation score percentage (default: 0)",
    "  --timeout-ms <ms>       Per-mutant Vitest timeout in milliseconds (default: 15000)",
    "  --dry-run               Discover mutants and infer test targets without running tests",
    "  --json                  Output structured JSON report",
    "  --help, -h              Print usage help",
  ].join("\n");
}

if (import.meta.main) {
  let args: MutateArgs;
  try {
    args = parseMutateArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`mutate: ${err instanceof Error ? err.message : String(err)}`);
    console.error(usageText());
    process.exit(1);
  }

  if (args.help) {
    console.log(usageText());
    process.exit(0);
  }

  try {
    const report = runMutationSuite({
      rootDir: REPO_ROOT,
      target: args.target,
      tests: args.tests,
      limit: args.limit,
      seed: args.seed,
      timeoutMs: args.timeoutMs,
      dryRun: args.dryRun,
    });

    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatMutationReport(report));
    }

    if (!args.dryRun && report.scorePct < args.minScore) {
      console.error(`mutate: score ${report.scorePct}% is below --min-score ${args.minScore}%`);
      process.exit(1);
    }
  } catch (err) {
    console.error(`mutate: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
