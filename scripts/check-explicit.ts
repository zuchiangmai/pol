// Automated explicitness and architecture gates (run by `npm run verify`):
//
// - domain-watch: domain plugins do not subscribe directly to `store.watch` or
//   `ctx.on("store/...")`; data flows through `ctx.projections.register(unit)`.
// - no-market-settled: workshop apps (`market/*/src/`) never call `<unit>.settled()`,
//   which waits on host `initialSync`; they read `derive` sources or `localReady(unit)`.
// - as-unknown: double/escape casts (`as unknown`) are ratcheted per file and
//   may only shrink; `as any` and `as never` are forbidden.
// - plugin-export-shape: a plugin entry does not mix `export default` with a
//   named `export function apply` / `export const apply` (Cordis loader drops
//   `inject` when both appear).
// - entry-exports: workshop app entries (`market/*/src/index.ts`) export only
//   `{ name, inject, grants, types, Config, apply }` (plus types); client UI
//   entries (`**/src/client/index.ts`) export only `{ name, inject, Config, apply }`.
// - unit-tested: every `Unit` in `market/` and `packages/` (whether annotated
//   with `: Unit<...>` or passed to `projections.register(...)`) must be exported
//   and passed into `checkUnit(...)` in its package's `test/`.
// - no-implicit-global: plugins do not write shared state onto `globalThis`.
// - doc-budget: standing architecture and developer guides stay within strict
//   byte and line budgets.
//
// Legacy exemptions in `scripts/check-explicit-exempt.json` only shrink.
//
//   node scripts/check-explicit.ts
//   node scripts/check-explicit.ts --baseline

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kindOf } from "./check-deps.ts";

const EXEMPT_FILE = "scripts/check-explicit-exempt.json";

export interface DocBudget {
  readonly path: string;
  readonly maxBytes: number;
  readonly maxLines: number;
}

export const DOC_BUDGETS: readonly DocBudget[] = [
  { path: "AGENTS.md", maxBytes: 15_000, maxLines: 160 },
  { path: "ARCHITECTURE.md", maxBytes: 16_000, maxLines: 320 },
  { path: "CONTRIBUTING.md", maxBytes: 10_000, maxLines: 100 },
  { path: "docs/前端质量标准.md", maxBytes: 14_000, maxLines: 140 },
  { path: "docs/插件开发指南.md", maxBytes: 16_000, maxLines: 280 },
  { path: "market/README.md", maxBytes: 14_000, maxLines: 150 },
  { path: "packages/ui/README.md", maxBytes: 20_000, maxLines: 220 },
];

const MARKET_ENTRY_EXPORTS: ReadonlySet<string> = new Set(["name", "inject", "grants", "types", "Config", "apply"]);
const CLIENT_ENTRY_EXPORTS: ReadonlySet<string> = new Set(["name", "inject", "Config", "apply"]);

export interface ExplicitExempt {
  readonly file: string;
  readonly rule: "domain-watch" | "as-unknown";
  /** For `as-unknown`: maximum allowed occurrences in `file` (must match actual count and only shrink). */
  readonly max?: number;
  readonly why: string;
}

interface SourceFile {
  readonly path: string;
  readonly pkgDir: string;
  readonly pkgName: string;
  readonly text: string;
}

const SKIP = new Set(["node_modules", "dist", "test", "l10n", "vendor"]);

function readPkgName(root: string, pkgDir: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(root, pkgDir, "package.json"), "utf8")) as { name?: string };
    return pkg.name ?? pkgDir;
  } catch {
    return pkgDir;
  }
}

function collectSources(root: string, pkgDir: string, pkgName: string, relDir: string, out: SourceFile[]): void {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) collectSources(root, pkgDir, pkgName, rel, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push({ path: rel, pkgDir, pkgName, text: readFileSync(join(root, rel), "utf8") });
    }
  }
}

function allSources(root: string): SourceFile[] {
  const out: SourceFile[] = [];
  for (const group of ["apps", "packages", "packages/client", "market"]) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of readdirSync(gPath)) {
      const pkgDir = `${group}/${name}`;
      if (!statSync(join(root, pkgDir, "src"), { throwIfNoEntry: false })?.isDirectory()) continue;
      collectSources(root, pkgDir, readPkgName(root, pkgDir), `${pkgDir}/src`, out);
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function readPackageTests(root: string, pkgDir: string): string {
  const chunks: string[] = [];
  const walk = (relDir: string): void => {
    const full = join(root, relDir);
    if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const name of readdirSync(full)) {
      const rel = `${relDir}/${name}`;
      const st = statSync(join(root, rel));
      if (st.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(name)) chunks.push(readFileSync(join(root, rel), "utf8"));
    }
  };
  walk(`${pkgDir}/test`);
  return chunks.join("\n");
}

function stripComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < text.length) {
        const c = text[i] ?? "";
        out += c;
        i++;
        if (c === "\\" && i < text.length) {
          out += text[i] ?? "";
          i++;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    out += ch ?? "";
    i++;
  }
  return out;
}

/** Count `as unknown` occurrences outside comments. */
export function countAsUnknown(text: string): number {
  return (stripComments(text).match(/\bas\s+unknown\b/g) ?? []).length;
}

/** Count `as any` or `as never` escape casts outside comments. */
export function countUnsafeCasts(text: string): { any: number; never: number } {
  const stripped = stripComments(text);
  return {
    any: (stripped.match(/\bas\s+any\b/g) ?? []).length,
    never: (stripped.match(/\bas\s+never\b/g) ?? []).length,
  };
}

export function hasDomainWatch(text: string): boolean {
  const stripped = stripComments(text);
  return /\bstore\??\.watch\(|\.on\(\s*["']store\/(?:changed|batch)["']/.test(stripped);
}

/** Detect `<projection>.settled()` calls (excluding `city.settled()` / `services.settled()`). */
export function hasProjectionSettledCall(text: string): boolean {
  const stripped = stripComments(text);
  for (const m of stripped.matchAll(/\b([A-Za-z_$][\w$]*)\.settled\s*\(/g)) {
    const receiver = m[1] ?? "";
    if (receiver !== "city" && receiver !== "services" && receiver !== "cities") return true;
  }
  return false;
}

export function mixesPluginExportShape(text: string): boolean {
  const stripped = stripComments(text);
  return /\bexport\s+default\b/.test(stripped) && /\bexport\s+(?:async\s+)?(?:function|const)\s+apply\b/.test(stripped);
}

export function writesGlobalThis(text: string): boolean {
  const stripped = stripComments(text);
  return /\bglobalThis(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])\s*=(?!=)/.test(stripped);
}

/** Extract runtime value export names from a module (ignoring `export type` and `interface`/`type` declarations). */
export function exportedValueNames(text: string): string[] {
  const stripped = stripComments(text);
  const names: string[] = [];
  if (/\bexport\s+default\b/.test(stripped)) names.push("default");
  for (const m of stripped.matchAll(/\bexport\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) {
    if (m[1]) names.push(m[1]);
  }
  for (const m of stripped.matchAll(/\bexport\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g)) {
    if (m[1]) names.push(m[1]);
  }
  for (const m of stripped.matchAll(/\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    if (m[1]) names.push(m[1]);
  }
  for (const m of stripped.matchAll(/\bexport\s+(?:const|let|var)\s+\{([^}]+)\}/g)) {
    for (const raw of (m[1] ?? "").split(",")) {
      const part = raw.trim();
      if (part === "") continue;
      const colonIdx = part.indexOf(":");
      const bound = (colonIdx >= 0 ? part.slice(colonIdx + 1) : part).split("=")[0]?.trim() ?? "";
      if (/^[A-Za-z_$][\w$]*$/.test(bound)) names.push(bound);
    }
  }
  for (const m of stripped.matchAll(/\bexport\s+(?!type\b)\{([^}]+)\}/g)) {
    for (const raw of (m[1] ?? "").split(",")) {
      const part = raw.trim();
      if (part === "" || /^type\s+/.test(part)) continue;
      const segments = part.split(/\s+as\s+/);
      const alias = (segments.at(-1) ?? "").trim();
      if (/^[A-Za-z_$][\w$]*$/.test(alias)) names.push(alias);
    }
  }
  for (const m of stripped.matchAll(/\bexport\s+(?!type\b)\*(?:\s+as\s+([A-Za-z_$][\w$]*))?\s+from\b/g)) {
    names.push(m[1] ?? "*");
  }
  return [...new Set(names)];
}

/** Extract exported `Unit<...>` factory or constant names from a source file. */
export function exportedUnitNames(text: string): string[] {
  const stripped = stripComments(text);
  const out: string[] = [];
  for (const m of stripped.matchAll(/\bexport\s+(?:function|const)\s+([A-Za-z_$][\w$]*)[^{=;]*:\s*Unit\s*</g)) {
    if (m[1]) out.push(m[1]);
  }
  return [...new Set(out)];
}

/** Extract unit identifiers passed into `projections.register(<name>(...))` or `projections.register(<name>)`. */
export function registeredUnitCalleeNames(text: string): string[] {
  const stripped = stripComments(text);
  const out: string[] = [];
  for (const m of stripped.matchAll(/\bprojections\.register\(\s*([A-Za-z_$][\w$]*)\b/g)) {
    const callee = m[1] ?? "";
    if (callee !== "" && callee !== "unit" && callee !== "u" && callee !== "sliceUnit" && callee !== "allUnit") {
      out.push(callee);
    }
  }
  return [...new Set(out)];
}

/** Detect unexported inline `Unit<...>` definitions (`const u: Unit<...> =` or `projections.register({ ... })`). */
export function hasInlineUntestedUnit(text: string): boolean {
  const stripped = stripComments(text);
  if (/(?<!export\s)\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*:\s*Unit\s*</.test(stripped)) return true;
  if (/\bprojections\.register\(\s*(?:\{|sliceUnit\b|allUnit\b)/.test(stripped)) return true;
  return false;
}

/**
 * Verifies that `unitName` is genuinely passed into `checkUnit(...)` in `tests`:
 * either directly (`checkUnit(unitName(...))`) or via a local binding (`const u = unitName(...); checkUnit(u, ...)`).
 */
export function isUnitCheckedInTests(tests: string, unitName: string): boolean {
  const direct = new RegExp(`\\bcheckUnit\\s*\\(\\s*${unitName}\\b`);
  if (direct.test(tests)) return true;
  const boundVars = new Set<string>();
  const bindingPattern = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${unitName}\\b`, "g");
  for (const m of tests.matchAll(bindingPattern)) {
    if (m[1]) boundVars.add(m[1]);
  }
  for (const varName of boundVars) {
    if (new RegExp(`\\bcheckUnit\\s*\\(\\s*${varName}\\b`).test(tests)) return true;
  }
  return false;
}

/** The exemption list at a git ref, or undefined when that ref does not have one yet. */
export function listAt(root: string, ref: string): ExplicitExempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    ) as ExplicitExempt[];
  } catch {
    return undefined;
  }
}

export function scanBaseline(root: string): ExplicitExempt[] {
  const out: ExplicitExempt[] = [];
  for (const file of allSources(root)) {
    if (kindOf(file.pkgName) === "domain" && hasDomainWatch(file.text)) {
      out.push({
        file: file.path,
        rule: "domain-watch",
        why: "pre-projection store.watch; migrate to ctx.projections.register(unit)",
      });
    }
    const n = countAsUnknown(file.text);
    if (n > 0) {
      out.push({
        file: file.path,
        rule: "as-unknown",
        max: n,
        why: "pre-gate type cast; narrow or replace with typed contract",
      });
    }
  }
  return out.sort((a, b) => (a.rule !== b.rule ? (a.rule < b.rule ? -1 : 1) : a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

export function check(root: string, before: readonly ExplicitExempt[] | undefined): string[] {
  const problems: string[] = [];

  for (const budget of DOC_BUDGETS) {
    const docPath = join(root, budget.path);
    if (!statSync(docPath, { throwIfNoEntry: false })?.isFile()) continue;
    const raw = readFileSync(docPath);
    const lines = raw.toString("utf8").split("\n").length;
    if (raw.byteLength > budget.maxBytes) {
      problems.push(`${budget.path}: doc-budget: ${raw.byteLength} bytes exceeds ${budget.maxBytes} byte cap`);
    }
    if (lines > budget.maxLines) {
      problems.push(`${budget.path}: doc-budget: ${lines} lines exceeds ${budget.maxLines} line cap`);
    }
  }

  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as ExplicitExempt[];
  const byKey = new Map<string, ExplicitExempt>();
  for (const e of exempt) {
    const k = `${e.rule}:${e.file}`;
    if (byKey.has(k)) problems.push(`${EXEMPT_FILE}: duplicate entry ${k}`);
    if (e.why.trim() === "") problems.push(`${EXEMPT_FILE}: ${k} says no why`);
    byKey.set(k, e);
  }
  const used = new Set<string>();
  const testCache = new Map<string, string>();
  const testsOf = (pkgDir: string): string => {
    const cached = testCache.get(pkgDir);
    if (cached !== undefined) return cached;
    const loaded = stripComments(readPackageTests(root, pkgDir));
    testCache.set(pkgDir, loaded);
    return loaded;
  };
  const pkgExportedValues = new Map<string, Set<string>>();

  const sources = allSources(root);
  for (const file of sources) {
    let set = pkgExportedValues.get(file.pkgDir);
    if (!set) {
      set = new Set<string>();
      pkgExportedValues.set(file.pkgDir, set);
    }
    for (const name of exportedValueNames(file.text)) set.add(name);
  }

  for (const file of sources) {
    if (mixesPluginExportShape(file.text)) {
      problems.push(`${file.path}: plugin-export-shape: mixes export default with named apply (Cordis drops inject)`);
    }
    if (/^market\/[^/]+\/src\//.test(file.path) && hasProjectionSettledCall(file.text)) {
      problems.push(
        `${file.path}: no-market-settled: projection .settled() waits on host initialSync; use derive(...) or localReady(unit) instead`,
      );
    }
    if (/^market\/[^/]+\/src\/index\.ts$/.test(file.path)) {
      const extra = exportedValueNames(file.text).filter((name) => !MARKET_ENTRY_EXPORTS.has(name));
      if (extra.length > 0) {
        problems.push(
          `${file.path}: entry-exports: exports [${extra.join(", ")}]; workshop app entry may only export name, inject, grants, types, Config, apply`,
        );
      }
    }
    if (file.path.endsWith("/src/client/index.ts")) {
      const extra = exportedValueNames(file.text).filter((name) => !CLIENT_ENTRY_EXPORTS.has(name));
      if (extra.length > 0) {
        problems.push(
          `${file.path}: entry-exports: exports [${extra.join(", ")}]; client entry may only export name, inject, Config, apply`,
        );
      }
    }
    if (
      file.pkgName !== "@pol/contract" &&
      file.pkgName !== "@pol/device" &&
      file.pkgName !== "@pol/app-kit" &&
      (file.path.startsWith("market/") || file.path.startsWith("packages/"))
    ) {
      if (hasInlineUntestedUnit(file.text)) {
        problems.push(`${file.path}: unit-tested: inline Unit must be exported and verified with checkUnit(...) in ${file.pkgDir}/test/`);
      }
      const units = new Set<string>([...exportedUnitNames(file.text), ...registeredUnitCalleeNames(file.text)]);
      if (units.size > 0) {
        const tests = testsOf(file.pkgDir);
        const exportedInPkg = pkgExportedValues.get(file.pkgDir) ?? new Set<string>();
        for (const unitName of units) {
          if (!exportedInPkg.has(unitName)) {
            problems.push(`${file.path}: unit-tested: registered Unit "${unitName}" must be exported for checkUnit(...) testing`);
          } else if (!isUnitCheckedInTests(tests, unitName)) {
            problems.push(`${file.path}: unit-tested: Unit "${unitName}" is not passed to checkUnit(...) in ${file.pkgDir}/test/`);
          }
        }
      }
    }
    if (!file.path.startsWith("packages/boot/") && !file.path.startsWith("apps/web/") && writesGlobalThis(file.text)) {
      problems.push(`${file.path}: no-implicit-global: writes shared state onto globalThis`);
    }
    if (kindOf(file.pkgName) === "domain" && hasDomainWatch(file.text)) {
      const k = `domain-watch:${file.path}`;
      if (byKey.has(k)) used.add(k);
      else problems.push(`${file.path}: domain-watch: domain plugin subscribes directly to store; register a projection unit instead`);
    }
    const unsafe = countUnsafeCasts(file.text);
    if (unsafe.any > 0) problems.push(`${file.path}: as-any: ${unsafe.any} 'as any' cast(s) not allowed`);
    if (unsafe.never > 0) problems.push(`${file.path}: as-never: ${unsafe.never} 'as never' cast(s) not allowed`);
    const casts = countAsUnknown(file.text);
    if (casts > 0) {
      const k = `as-unknown:${file.path}`;
      const entry = byKey.get(k);
      if (!entry) {
        problems.push(`${file.path}: as-unknown: ${casts} 'as unknown' cast(s) not in ${EXEMPT_FILE}`);
      } else {
        used.add(k);
        const max = entry.max ?? 0;
        if (casts > max) problems.push(`${file.path}: as-unknown: ${casts} casts exceed ratcheted max ${max}`);
        else if (casts < max) problems.push(`${EXEMPT_FILE}: ${k} has max ${max} but actual count is ${casts}: tighten max`);
      }
    }
  }

  for (const [k, entry] of byKey) {
    if (!used.has(k)) problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) breaks it no more: remove the entry`);
  }

  if (before) {
    const beforeMap = new Map(before.map((e) => [`${e.rule}:${e.file}`, e]));
    for (const [k, entry] of byKey) {
      const prev = beforeMap.get(k);
      if (!prev) {
        problems.push(`${EXEMPT_FILE}: ${k} is not in origin/main's list; the list only shrinks`);
      } else if (entry.rule === "as-unknown" && (entry.max ?? 0) > (prev.max ?? 0)) {
        problems.push(`${EXEMPT_FILE}: ${k} raised max from ${prev.max ?? 0} to ${entry.max ?? 0}; the ratchet only shrinks`);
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
  if (process.argv.includes("--baseline")) {
    const list = scanBaseline(root);
    writeFileSync(join(root, EXEMPT_FILE), `${JSON.stringify(list, null, 2)}\n`);
    const watches = list.filter((e) => e.rule === "domain-watch").length;
    const casts = list.filter((e) => e.rule === "as-unknown").reduce((s, e) => s + (e.max ?? 0), 0);
    console.log(`wrote ${EXEMPT_FILE}: ${watches} domain-watch, ${casts} as-unknown across ${list.length} entries`);
    process.exit(0);
  }
  const problems = check(root, listAt(root, "origin/main"));
  for (const p of problems) console.error(`BAD ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  explicitness rules hold (${EXEMPT_FILE} ratchets legacy debt)`);
}
