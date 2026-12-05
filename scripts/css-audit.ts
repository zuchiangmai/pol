import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const CSS_EXEMPT_FILE = "scripts/check-ui-css-exempt.json";
export const TOKENS_FILE = "packages/client/ui-theme/src/tokens.css";

/** Rule identifier for CSS token hygiene checks. */
export type CssRuleId = "undefined-ui-var" | "raw-css-color";

/** Per-file ratcheted ceiling of legacy CSS token violations in `check-ui-css-exempt.json`. */
export interface CssExempt {
  readonly file: string;
  readonly rule: CssRuleId;
  readonly max: number;
}

/** Single CSS violation with 1-based source location and offending token or literal. */
export interface CssHit {
  readonly line: number;
  readonly col: number;
  readonly detail: string;
}

interface CssToken {
  readonly kind: "word" | "symbol" | "other";
  readonly text: string;
  readonly line: number;
  readonly col: number;
}

interface CssDeclaration {
  readonly prop: string;
  readonly tokens: readonly CssToken[];
}

const SKIP_DIRS = new Set(["node_modules", "dist", "test", "l10n", "vendor"]);
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_FN = /^(?:rgba?|hsla?)$/i;
const UI_VAR_NAME = /^--ui-[a-zA-Z0-9-]+$/;

const UNDEFINED_VAR_FIX =
  "replace with a real token from @pol/ui-theme/tokens.css (--ui-bg, --ui-raised, --ui-soft, --ui-ink, --ui-muted, --ui-line, --ui-accent, --ui-on-accent, --ui-danger, --ui-ok, --ui-hover, --ui-font-mono, --ui-radius-md, --ui-shadow-1) or declare the custom property locally";

const RAW_COLOR_FIX =
  "use semantic tokens from @pol/ui-theme/tokens.css (--ui-bg, --ui-raised, --ui-soft, --ui-ink, --ui-muted, --ui-line, --ui-accent, --ui-danger, --ui-ok), transparent/currentColor, or color-mix(in srgb, var(--ui-...) <pct>%, transparent)";

function isClientCss(path: string): boolean {
  if (!path.endsWith(".css")) return false;
  if (path.startsWith("market/health/") || path.startsWith("market/health-desk/")) return false;
  return (
    path.startsWith("packages/client/") || /^packages\/app-[^/]+\/src\/client\//.test(path) || /^market\/[^/]+\/src\/client\//.test(path)
  );
}

function walkCss(root: string, dir: string, out: string[]): void {
  const full = join(root, dir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full).sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const rel = `${dir}/${name}`;
    const st = statSync(join(root, rel), { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) walkCss(root, rel, out);
    else if (isClientCss(rel)) out.push(rel);
  }
}

function clientCssFiles(root: string): string[] {
  const out: string[] = [];
  walkCss(root, "packages/client", out);
  const packagesDir = join(root, "packages");
  if (statSync(packagesDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(packagesDir).sort()) {
      if (name.startsWith("app-")) walkCss(root, `packages/${name}/src/client`, out);
    }
  }
  const marketDir = join(root, "market");
  if (statSync(marketDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(marketDir).sort()) {
      if (name === "health" || name === "health-desk") continue;
      walkCss(root, `market/${name}/src/client`, out);
    }
  }
  return out;
}

function tokenizeCss(text: string): CssToken[] {
  const tokens: CssToken[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = text.length;

  const advance = (count = 1): void => {
    for (let k = 0; k < count && i < n; k++) {
      if (text[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  while (i < n) {
    const ch = text[i] ?? "";
    if (ch === "/" && text[i + 1] === "*") {
      advance(2);
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) advance(1);
      if (i < n) advance(2);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      advance(1);
      while (i < n) {
        if (text[i] === "\\") {
          advance(2);
          continue;
        }
        if (text[i] === quote) {
          advance(1);
          break;
        }
        advance(1);
      }
      continue;
    }
    if (/\s/.test(ch)) {
      advance(1);
      continue;
    }
    const startLine = line;
    const startCol = col;
    if (ch === "{" || ch === "}" || ch === ";" || ch === ":" || ch === "(" || ch === ")" || ch === ",") {
      tokens.push({ kind: "symbol", text: ch, line: startLine, col: startCol });
      advance(1);
      continue;
    }
    if (ch === "#") {
      let word = "#";
      advance(1);
      while (i < n && /[a-zA-Z0-9_-]/.test(text[i] ?? "")) {
        word += text[i];
        advance(1);
      }
      tokens.push({ kind: "word", text: word, line: startLine, col: startCol });
      continue;
    }
    if (/[a-zA-Z_-]/.test(ch)) {
      let word = "";
      while (i < n && /[a-zA-Z0-9_-]/.test(text[i] ?? "")) {
        word += text[i];
        advance(1);
      }
      if (word.toLowerCase() === "url" && text[i] === "(") {
        advance(1);
        let depth = 1;
        while (i < n && depth > 0) {
          const c = text[i] ?? "";
          if (c === '"' || c === "'") {
            const q = c;
            advance(1);
            while (i < n) {
              if (text[i] === "\\") {
                advance(2);
                continue;
              }
              if (text[i] === q) {
                advance(1);
                break;
              }
              advance(1);
            }
            continue;
          }
          if (c === "(") depth++;
          else if (c === ")") depth--;
          advance(1);
        }
        continue;
      }
      tokens.push({ kind: "word", text: word, line: startLine, col: startCol });
      continue;
    }
    tokens.push({ kind: "other", text: ch, line: startLine, col: startCol });
    advance(1);
  }

  return tokens;
}

function parseDeclarations(text: string): CssDeclaration[] {
  const tokens = tokenizeCss(text);
  const out: CssDeclaration[] = [];
  let stmt: CssToken[] = [];
  let parenDepth = 0;

  const flush = (): void => {
    if (stmt.length >= 2 && stmt[0]?.kind === "word" && stmt[1]?.kind === "symbol" && stmt[1].text === ":") {
      out.push({ prop: stmt[0].text, tokens: stmt.slice(2) });
    }
    stmt = [];
    parenDepth = 0;
  };

  for (const tok of tokens) {
    if (tok.kind === "symbol" && tok.text === "(") {
      parenDepth++;
      stmt.push(tok);
      continue;
    }
    if (tok.kind === "symbol" && tok.text === ")") {
      if (parenDepth > 0) parenDepth--;
      stmt.push(tok);
      continue;
    }
    if (parenDepth === 0 && tok.kind === "symbol") {
      if (tok.text === "{") {
        stmt = [];
        continue;
      }
      if (tok.text === ";" || tok.text === "}") {
        flush();
        continue;
      }
    }
    stmt.push(tok);
  }
  flush();
  return out;
}

/** Collect all `--ui-*` custom properties declared in a CSS stylesheet. */
export function collectDefinedUiVars(text: string): Set<string> {
  const defined = new Set<string>();
  for (const decl of parseDeclarations(text)) {
    if (UI_VAR_NAME.test(decl.prop)) defined.add(decl.prop);
  }
  return defined;
}

/** Find all `var(--ui-...)` references in `text` whose custom property is not in `globalDefined` or declared locally. */
export function findUndefinedUiVars(text: string, globalDefined: ReadonlySet<string>): CssHit[] {
  const decls = parseDeclarations(text);
  const localDefined = new Set<string>();
  for (const decl of decls) {
    if (UI_VAR_NAME.test(decl.prop)) localDefined.add(decl.prop);
  }
  const hits: CssHit[] = [];
  for (const decl of decls) {
    const toks = decl.tokens;
    for (let i = 0; i + 2 < toks.length; i++) {
      const fn = toks[i];
      const open = toks[i + 1];
      const arg = toks[i + 2];
      if (
        fn?.kind === "word" &&
        fn.text.toLowerCase() === "var" &&
        open?.kind === "symbol" &&
        open.text === "(" &&
        arg?.kind === "word" &&
        UI_VAR_NAME.test(arg.text)
      ) {
        if (!globalDefined.has(arg.text) && !localDefined.has(arg.text)) {
          hits.push({ line: arg.line, col: arg.col, detail: arg.text });
        }
      }
    }
  }
  return hits;
}

/** Find all raw hardcoded CSS color literals (`#hex`, `rgb(...)`, `rgba(...)`, `hsl(...)`, `hsla(...)`) in declaration values. */
export function findRawCssColors(text: string): CssHit[] {
  const decls = parseDeclarations(text);
  const hits: CssHit[] = [];
  for (const decl of decls) {
    const toks = decl.tokens;
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i];
      if (tok?.kind !== "word") continue;
      if (HEX_COLOR.test(tok.text)) {
        hits.push({ line: tok.line, col: tok.col, detail: tok.text });
        continue;
      }
      const next = toks[i + 1];
      if (COLOR_FN.test(tok.text) && next?.kind === "symbol" && next.text === "(") {
        hits.push({ line: tok.line, col: tok.col, detail: `${tok.text}(...)` });
      }
    }
  }
  return hits;
}

/** Read `check-ui-css-exempt.json` at `ref`, or `undefined` when absent. */
export function listCssAt(root: string, ref: string): CssExempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${CSS_EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    ) as CssExempt[];
  } catch {
    return undefined;
  }
}

function loadGlobalTokens(root: string): Set<string> {
  const tokensPath = join(root, TOKENS_FILE);
  if (!statSync(tokensPath, { throwIfNoEntry: false })?.isFile()) return new Set();
  return collectDefinedUiVars(readFileSync(tokensPath, "utf8"));
}

/** Scan all client CSS files in `root` and return ratcheted per-file violation counts. */
export function scanCssBaseline(root: string): CssExempt[] {
  const globalDefined = loadGlobalTokens(root);
  const out: CssExempt[] = [];
  for (const file of clientCssFiles(root)) {
    const text = readFileSync(join(root, file), "utf8");
    const undef = findUndefinedUiVars(text, globalDefined).length;
    if (undef > 0) out.push({ file, rule: "undefined-ui-var", max: undef });
    if (file !== TOKENS_FILE) {
      const raw = findRawCssColors(text).length;
      if (raw > 0) out.push({ file, rule: "raw-css-color", max: raw });
    }
  }
  return out;
}

function readLocalCssExempt(root: string): CssExempt[] {
  const exemptPath = join(root, CSS_EXEMPT_FILE);
  if (!statSync(exemptPath, { throwIfNoEntry: false })?.isFile()) return [];
  return JSON.parse(readFileSync(exemptPath, "utf8")) as CssExempt[];
}

function formatCssProblem(file: string, rule: CssRuleId, hit: CssHit, count: number, max?: number): string {
  const loc = `${file}:${hit.line}:${hit.col}`;
  if (rule === "undefined-ui-var") {
    const scope =
      max === undefined ? `${count} undefined --ui-* reference(s)` : `${count} undefined --ui-* references exceed ratcheted max ${max}`;
    return `${loc}: undefined-ui-var (standard 27): var(${hit.detail}) is not defined in ${TOKENS_FILE} or this stylesheet (${scope}) — Fix: ${UNDEFINED_VAR_FIX}`;
  }
  const scope = max === undefined ? `${count} raw CSS color literal(s)` : `${count} raw CSS color literals exceed ratcheted max ${max}`;
  return `${loc}: raw-css-color (standard 27): hardcoded CSS color literal '${hit.detail}' outside ${TOKENS_FILE} (${scope}) — Fix: ${RAW_COLOR_FIX}`;
}

/** Audit client CSS files for undefined `--ui-*` tokens and raw CSS color literals, ratcheting `check-ui-css-exempt.json` against `before`. */
export function auditCssTokens(root: string, before: readonly CssExempt[] | undefined): string[] {
  const problems: string[] = [];
  const exempt = readLocalCssExempt(root);
  const keyOf = (file: string, rule: CssRuleId): string => `${rule}\u0000${file}`;
  const byKey = new Map<string, CssExempt>();

  for (const entry of exempt) {
    if (entry.rule !== "undefined-ui-var" && entry.rule !== "raw-css-color") {
      problems.push(`${CSS_EXEMPT_FILE}: ${entry.file} names unknown CSS rule ${String(entry.rule)}`);
      continue;
    }
    const key = keyOf(entry.file, entry.rule);
    if (byKey.has(key)) problems.push(`${CSS_EXEMPT_FILE}: duplicate entry ${entry.file} (${entry.rule})`);
    if (!Number.isInteger(entry.max) || entry.max <= 0) {
      problems.push(`${CSS_EXEMPT_FILE}: ${entry.file} (${entry.rule}) must have a positive integer max (got ${String(entry.max)})`);
    }
    byKey.set(key, entry);
  }

  const globalDefined = loadGlobalTokens(root);
  const actualCounts = new Map<string, number>();

  const SHARED_LAYERED_SHEETS = [
    TOKENS_FILE,
    "packages/client/ui-kit/src/kiln.css",
    "packages/client/ui-layout/src/client/base.css",
    "packages/client/ui-layout/src/client/shell.css",
  ];
  for (const shared of SHARED_LAYERED_SHEETS) {
    const abs = join(root, shared);
    if (!statSync(abs, { throwIfNoEntry: false })?.isFile()) continue;
    const text = readFileSync(abs, "utf8");
    if (!/@layer\b/.test(text)) {
      problems.push(
        `${shared}: unlayered-shared-css (standard 28): canonical shared stylesheet must declare @layer so package styles override deterministically — Fix: declare '@layer tokens, base, v02, parts;' and wrap shared rules in a layer`,
      );
    }
  }

  for (const file of clientCssFiles(root)) {
    const text = readFileSync(join(root, file), "utf8");
    if (/^market\/[^/]+\/src\/client\//.test(file) && /@layer\b/.test(text)) {
      problems.push(
        `${file}: layered-app-css (standard 28): workshop app stylesheet must stay unlayered so it overrides shared layers deterministically — Fix: remove @layer from ${file}`,
      );
    }
    const checks: readonly (readonly [CssRuleId, readonly CssHit[]])[] = [
      ["undefined-ui-var", findUndefinedUiVars(text, globalDefined)],
      ...(file === TOKENS_FILE ? [] : ([["raw-css-color", findRawCssColors(text)]] as const)),
    ];
    for (const [rule, hits] of checks) {
      const key = keyOf(file, rule);
      actualCounts.set(key, hits.length);
      const entry = byKey.get(key);
      if (!entry) {
        if (hits.length > 0 && hits[0]) {
          problems.push(formatCssProblem(file, rule, hits[0], hits.length));
        }
        continue;
      }
      if (hits.length > entry.max) {
        const extra = hits[entry.max] ?? hits[0];
        if (extra) problems.push(formatCssProblem(file, rule, extra, hits.length, entry.max));
      }
    }
  }

  for (const entry of exempt) {
    if (entry.rule !== "undefined-ui-var" && entry.rule !== "raw-css-color") continue;
    const count = actualCounts.get(keyOf(entry.file, entry.rule)) ?? 0;
    if (count === 0) {
      problems.push(`${CSS_EXEMPT_FILE}: ${entry.file} (${entry.rule}) breaks it no more: take the entry out`);
    } else if (count < entry.max) {
      problems.push(`${CSS_EXEMPT_FILE}: ${entry.file} (${entry.rule}) has ${count} violation(s); lower max from ${entry.max} to ${count}`);
    }
  }

  if (before) {
    const beforeMap = new Map(before.map((e) => [keyOf(e.file, e.rule), e.max]));
    for (const entry of exempt) {
      if (entry.rule !== "undefined-ui-var" && entry.rule !== "raw-css-color") continue;
      const prev = beforeMap.get(keyOf(entry.file, entry.rule));
      if (prev === undefined) {
        problems.push(`${CSS_EXEMPT_FILE}: ${entry.file} (${entry.rule}) is not in origin/main's list; the list only shrinks`);
      } else if (entry.max > prev) {
        problems.push(`${CSS_EXEMPT_FILE}: ${entry.file} (${entry.rule}) raised max from ${prev} to ${entry.max}; the list only shrinks`);
      }
    }
    if (exempt.length > before.length) {
      problems.push(`${CSS_EXEMPT_FILE}: ${exempt.length} entries, origin/main's has ${before.length}; the list only shrinks`);
    }
  }

  return problems;
}
