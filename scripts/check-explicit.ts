// Automated explicitness and architecture gates (run by `npm run verify`):
//
// - domain-watch: domain plugins do not subscribe directly to `store.watch` or
//   `ctx.on("store/...")`; data flows through `ctx.projections.register(unit)`.
// - as-unknown: double/escape casts (`as unknown`) are ratcheted per file and
//   may only shrink.
// - plugin-export-shape: a plugin entry does not mix `export default` with a
//   named `export function apply` / `export const apply` (Cordis loader drops
//   `inject` when both appear).
// - no-implicit-global: plugins do not write shared state onto `globalThis`.
// - doc-budget: `ARCHITECTURE.md` stays concise (<= 16,000 bytes and <= 320 lines).
//
// Existing violations live in `scripts/check-explicit-exempt.json`. That list
// only shrinks: new entries or higher `max` counts than `origin/main` fail,
// and stale or loose entries fail until tightened or removed.
//
//   node scripts/check-explicit.ts
//   node scripts/check-explicit.ts --baseline   (bootstrap / tighten existing)

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kindOf } from "./check-deps.ts";

const EXEMPT_FILE = "scripts/check-explicit-exempt.json";
const ARCH_DOC = "ARCHITECTURE.md";
const ARCH_MAX_BYTES = 16_000;
const ARCH_MAX_LINES = 320;

export interface ExplicitExempt {
  readonly file: string;
  readonly rule: "domain-watch" | "as-unknown";
  /** For `as-unknown`: maximum allowed occurrences in `file` (must match actual count and only shrink). */
  readonly max?: number;
  readonly why: string;
}

interface SourceFile {
  readonly path: string;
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
      out.push({ path: rel, pkgName, text: readFileSync(join(root, rel), "utf8") });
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

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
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

export function mixesPluginExportShape(text: string): boolean {
  const stripped = stripComments(text);
  return /\bexport\s+default\b/.test(stripped) && /\bexport\s+(?:async\s+)?(?:function|const)\s+apply\b/.test(stripped);
}

export function writesGlobalThis(text: string): boolean {
  const stripped = stripComments(text);
  return /\bglobalThis(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])\s*=(?!=)/.test(stripped);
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
  const archPath = join(root, ARCH_DOC);
  if (statSync(archPath, { throwIfNoEntry: false })?.isFile()) {
    const raw = readFileSync(archPath);
    const lines = raw.toString("utf8").split("\n").length;
    if (raw.byteLength > ARCH_MAX_BYTES) {
      problems.push(`${ARCH_DOC}: doc-budget: ${raw.byteLength} bytes exceeds ${ARCH_MAX_BYTES} byte cap`);
    }
    if (lines > ARCH_MAX_LINES) {
      problems.push(`${ARCH_DOC}: doc-budget: ${lines} lines exceeds ${ARCH_MAX_LINES} line cap`);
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

  for (const file of allSources(root)) {
    if (mixesPluginExportShape(file.text)) {
      problems.push(`${file.path}: plugin-export-shape: mixes export default with named apply (Cordis drops inject)`);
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
