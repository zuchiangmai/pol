import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AstNode, lineColOf, parseModule, walkAst } from "./ast.ts";

const EXEMPT_FILE = "scripts/check-comments-exempt.json";

/** Per-file ratcheted ceiling of legacy implementation comments in `check-comments-exempt.json`. */
export interface CommentExempt {
  readonly file: string;
  readonly max: number;
}

/** Location and snippet of a disallowed implementation or non-exported comment. */
export interface DisallowedComment {
  readonly line: number;
  readonly col: number;
  readonly preview: string;
}

const LINE_DIRECTIVES = [
  "@ts-expect-error",
  "@ts-ignore",
  "@ts-nocheck",
  "@ts-check",
  "@vitest-environment",
  "biome-ignore",
  "vite-ignore",
  "/ <reference ",
  "/ <amd-",
  "The words of `t`: ",
];

const BLOCK_DIRECTIVES = ["biome-ignore", "@vite-ignore", "@__PURE__", "#__PURE__", "@__NO_SIDE_EFFECTS__", "#__NO_SIDE_EFFECTS__"];

const EXPORTED_MEMBER_TYPES = new Set([
  "TSPropertySignature",
  "TSMethodSignature",
  "TSCallSignatureDeclaration",
  "TSConstructSignatureDeclaration",
  "TSIndexSignature",
  "TSEnumMember",
]);

function collectAstSpans(ast: AstNode): {
  readonly nonCode: readonly (readonly [number, number])[];
  readonly docTargets: ReadonlySet<number>;
} {
  const nonCode: [number, number][] = [];
  const docTargets = new Set<number>();

  const markExportedTypeContainer = (decl: AstNode | undefined): void => {
    if (!decl) return;
    walkAst(decl, (inner) => {
      if (EXPORTED_MEMBER_TYPES.has(inner.type)) {
        docTargets.add(inner.start);
      } else if (inner.type === "PropertyDefinition" || inner.type === "MethodDefinition") {
        const key = inner.key as AstNode | undefined;
        if (inner.accessibility !== "private" && key?.type !== "PrivateIdentifier") {
          docTargets.add(inner.start);
          const decs = (inner.decorators as AstNode[] | undefined) ?? [];
          if (decs[0]) docTargets.add(decs[0].start);
        }
      }
    });
  };

  const body = (ast.body as unknown[] | undefined) ?? [];
  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") {
      docTargets.add(stmt.start);
      const decl = stmt.declaration as AstNode | undefined;
      if (decl) {
        docTargets.add(decl.start);
        const decs = (decl.decorators as AstNode[] | undefined) ?? [];
        if (decs[0]) docTargets.add(decs[0].start);
        if (
          decl.type === "TSInterfaceDeclaration" ||
          decl.type === "TSTypeAliasDeclaration" ||
          decl.type === "TSEnumDeclaration" ||
          decl.type === "ClassDeclaration"
        ) {
          markExportedTypeContainer(decl);
        }
      }
    }
  }

  walkAst(ast, (node) => {
    if (node.type === "Literal" || node.type === "TemplateElement" || node.type === "JSXText") {
      if (node.end > node.start) nonCode.push([node.start, node.end]);
    }
  });

  nonCode.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { nonCode, docTargets };
}

function insideSpans(pos: number, spans: readonly (readonly [number, number])[]): number {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = spans[mid];
    if (!span) break;
    if (pos < span[0]) hi = mid - 1;
    else if (pos >= span[1]) lo = mid + 1;
    else return span[1];
  }
  return -1;
}

function isAllowedLineDirective(body: string): boolean {
  const trimmed = body.trimStart();
  return LINE_DIRECTIVES.some((prefix) => trimmed.startsWith(prefix));
}

function isAllowedBlockDirective(body: string): boolean {
  const trimmed = body.trim();
  return BLOCK_DIRECTIVES.some((prefix) => trimmed.startsWith(prefix));
}

function advanceWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 0xfeff) i += 1;
    else break;
  }
  return i;
}

function summarizeComment(raw: string): string {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine.length <= 56 ? oneLine : `${oneLine.slice(0, 53)}...`;
}

/** Find all disallowed comments in `text` (banning line and non-doc block comments, keeping machine directives and exported contract JSDoc). */
export function findDisallowedComments(text: string, path?: string): DisallowedComment[] {
  let ast: AstNode;
  try {
    ast = parseModule(text, path);
  } catch {
    return [];
  }
  const { nonCode, docTargets } = collectAstSpans(ast);
  const rawComments: { kind: "line" | "block"; start: number; end: number; raw: string; body: string }[] = [];

  let i = text.startsWith("#!") ? text.indexOf("\n") + 1 || text.length : 0;
  while (i < text.length) {
    const skipTo = insideSpans(i, nonCode);
    if (skipTo > i) {
      i = skipTo;
      continue;
    }
    const c0 = text.charCodeAt(i);
    const c1 = text.charCodeAt(i + 1);
    if (c0 === 47 && c1 === 47) {
      const start = i;
      i += 2;
      while (i < text.length && text.charCodeAt(i) !== 10) i += 1;
      rawComments.push({ kind: "line", start, end: i, raw: text.slice(start, i), body: text.slice(start + 2, i) });
      continue;
    }
    if (c0 === 47 && c1 === 42) {
      const start = i;
      i += 2;
      while (i < text.length && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i += 1;
      const end = Math.min(text.length, i + 2);
      rawComments.push({ kind: "block", start, end, raw: text.slice(start, end), body: text.slice(start + 2, i) });
      i = end;
      continue;
    }
    i += 1;
  }

  const allowedJsDocIndices = new Set<number>();
  for (let idx = rawComments.length - 1; idx >= 0; idx--) {
    const c = rawComments[idx];
    if (c?.kind !== "block") continue;
    if (!c.raw.startsWith("/**") || c.raw.startsWith("/***")) continue;
    const nextTokenPos = advanceWhitespace(text, c.end);
    if (docTargets.has(nextTokenPos)) {
      allowedJsDocIndices.add(idx);
      continue;
    }
    const nextComment = rawComments[idx + 1];
    if (nextComment && nextComment.start === nextTokenPos && allowedJsDocIndices.has(idx + 1)) {
      allowedJsDocIndices.add(idx);
    }
  }

  const violations: DisallowedComment[] = [];
  for (let idx = 0; idx < rawComments.length; idx++) {
    const c = rawComments[idx];
    if (!c) continue;
    if (c.kind === "line" && isAllowedLineDirective(c.body)) continue;
    if (c.kind === "block" && (isAllowedBlockDirective(c.body) || allowedJsDocIndices.has(idx))) continue;
    const { line, col } = lineColOf(text, c.start);
    violations.push({ line, col, preview: summarizeComment(c.raw) });
  }
  return violations;
}

/** Find all disallowed `/* ... *\/` block comments in CSS `text` (allowing `biome-ignore` directives only). */
export function findDisallowedCssComments(text: string): DisallowedComment[] {
  const violations: DisallowedComment[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 34 || ch === 39) {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        const cur = text.charCodeAt(i);
        if (cur === 92) {
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const start = i;
      i += 2;
      while (i < text.length && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i += 1;
      const end = Math.min(text.length, i + 2);
      const body = text.slice(start + 2, i);
      if (!body.trim().startsWith("biome-ignore")) {
        const { line, col } = lineColOf(text, start);
        violations.push({ line, col, preview: summarizeComment(text.slice(start, end)) });
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return violations;
}

const SKIP = new Set(["node_modules", "dist", "l10n", "vendor", "fixtures", "vectors"]);

function collectDirFiles(root: string, relDir: string, out: string[]): void {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) collectDirFiles(root, rel, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name) && !name.endsWith(".d.ts")) out.push(rel);
  }
}

function collectCssDirFiles(root: string, relDir: string, out: string[]): void {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) collectCssDirFiles(root, rel, out);
    else if (name.endsWith(".css")) out.push(rel);
  }
}

function allCheckedCssFiles(root: string): string[] {
  if (statSync(join(root, ".git"), { throwIfNoEntry: false }) !== undefined) {
    try {
      const listed = execFileSync("git", ["-C", root, "ls-files", "--", "*.css"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).split("\n");
      return listed
        .filter((rel) => /^(?:apps|packages|market)\//.test(rel) && statSync(join(root, rel), { throwIfNoEntry: false })?.isFile() === true)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    } catch {
      return [];
    }
  }
  const out: string[] = [];
  for (const group of ["apps", "packages", "packages/client", "market"]) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const pkg of readdirSync(gPath)) {
      if (pkg === "client" && group === "packages") continue;
      collectCssDirFiles(root, `${group}/${pkg}`, out);
    }
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function allCheckedFiles(root: string): string[] {
  const out: string[] = [];
  for (const group of ["apps", "packages", "packages/client", "market"]) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const pkg of readdirSync(gPath)) {
      collectDirFiles(root, `${group}/${pkg}/src`, out);
      collectDirFiles(root, `${group}/${pkg}/test`, out);
    }
  }
  collectDirFiles(root, "scripts", out);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Read `check-comments-exempt.json` at `ref`, or `undefined` when absent on that ref. */
export function listAt(root: string, ref: string): CommentExempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    ) as CommentExempt[];
  } catch {
    return undefined;
  }
}

/** Scan all checked TypeScript/JS files in `root` and return ratcheted per-file comment counts. */
export function scanBaseline(root: string): CommentExempt[] {
  const out: CommentExempt[] = [];
  for (const file of allCheckedFiles(root)) {
    const count = findDisallowedComments(readFileSync(join(root, file), "utf8"), file).length;
    if (count > 0) out.push({ file, max: count });
  }
  return out;
}

/** Enforce zero implementation comments across `root`, ratcheting legacy files in `check-comments-exempt.json`. */
export function check(root: string, before: readonly CommentExempt[] | undefined): string[] {
  const problems: string[] = [];
  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as CommentExempt[];
  const byFile = new Map<string, number>();
  for (const entry of exempt) {
    if (byFile.has(entry.file)) problems.push(`${EXEMPT_FILE}: duplicate entry ${entry.file}`);
    if (!Number.isInteger(entry.max) || entry.max <= 0) {
      problems.push(`${EXEMPT_FILE}: ${entry.file} must have a positive integer max (got ${String(entry.max)})`);
    }
    byFile.set(entry.file, entry.max);
  }

  for (const file of allCheckedFiles(root)) {
    const hits = findDisallowedComments(readFileSync(join(root, file), "utf8"), file);
    const count = hits.length;
    const max = byFile.get(file);
    if (max === undefined) {
      if (count > 0) {
        const first = hits[0];
        problems.push(
          `${file}:${first?.line ?? 1}:${first?.col ?? 1}: no-comments: ${count} disallowed comment(s) (first: ${first?.preview ?? ""}) — Fix: delete '//' and '/* */' implementation comments; use clear names/types, or keep concise '/** ... */' contract JSDoc only on exported declarations`,
        );
      }
      continue;
    }
    if (count > max) {
      const extra = hits[max] ?? hits[0];
      problems.push(
        `${file}:${extra?.line ?? 1}:${extra?.col ?? 1}: no-comments: ${count} disallowed comments exceed ratcheted max ${max} (e.g. ${extra?.preview ?? ""}) — Fix: remove added '//' or '/* */' comment(s) instead of rationalizing in prose`,
      );
    }
  }

  for (const cssFile of allCheckedCssFiles(root)) {
    const hits = findDisallowedCssComments(readFileSync(join(root, cssFile), "utf8"));
    if (hits.length > 0) {
      const first = hits[0];
      problems.push(
        `${cssFile}:${first?.line ?? 1}:${first?.col ?? 1}: no-comments: ${hits.length} disallowed CSS comment(s) (first: ${first?.preview ?? ""}) — Fix: delete '/* ... */' block comments from stylesheets (only '/* biome-ignore ... */' directives are permitted)`,
      );
    }
  }

  if (before) {
    const beforeMap = new Map(before.map((e) => [e.file, e.max]));
    for (const [file, max] of byFile) {
      const prev = beforeMap.get(file);
      if (prev === undefined) {
        problems.push(`${EXEMPT_FILE}: ${file} is not in origin/main's list; new files must have zero implementation comments`);
      } else if (max > prev) {
        problems.push(`${EXEMPT_FILE}: ${file} raised max from ${prev} to ${max}; the comment ratchet only shrinks`);
      }
    }
    if (exempt.length > before.length) {
      problems.push(`${EXEMPT_FILE}: ${exempt.length} entries, origin/main has ${before.length}; the list only shrinks`);
    }
  }

  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  if (process.argv.includes("--baseline") || process.argv.includes("--tighten")) {
    const list = scanBaseline(root);
    writeFileSync(join(root, EXEMPT_FILE), `${JSON.stringify(list, null, 2)}\n`);
    const total = list.reduce((sum, e) => sum + e.max, 0);
    console.log(`wrote ${EXEMPT_FILE}: ${total} legacy comments ratcheted across ${list.length} files`);
    process.exit(0);
  }
  const problems = check(root, listAt(root, "origin/main"));
  for (const problem of problems) console.error(`BAD ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  zero new implementation comments (${EXEMPT_FILE} ratchets legacy comments downward)`);
}
