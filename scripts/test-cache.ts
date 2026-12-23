import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, posix } from "node:path";

export const CACHE_SCHEMA = "pol-test-cache-v2";
export const DEFAULT_MAX_DIGESTS = 12_000;
export const TIMINGS_VERSION = 1;
export const TIMINGS_EMA_ALPHA = 0.4;
const FULL_SHA = /^[0-9a-f]{40}$/;

const GROUPS = ["apps", "packages", "packages/client", "market", "vendor"] as const;
const TEST_ROOTS = ["apps", "packages", "market", "scripts"] as const;
const DEP_SECTIONS = ["dependencies", "peerDependencies", "devDependencies", "optionalDependencies"] as const;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".worktrees", ".delta", ".claude", ".cache"]);
const GLOBAL_ROOT_FILES = [
  ".node-version",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vitest.config.ts",
  "scripts/hant-words.ts",
  "scripts/test-cache.ts",
  "scripts/test-shard.ts",
] as const;
const CODE_RE = /\.[cm]?[jt]sx?$/;
const TEST_RE = /\.test\.[cm]?[jt]sx?$/;
const BUILTIN = new Set(builtinModules);
const REGEX_PRECEDERS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "^", "~", "<", ">"]);
const REGEX_KEYWORDS = new Set(["return", "typeof", "void", "delete", "in", "of", "instanceof", "new", "throw", "case", "yield", "await"]);

export interface ScannedModule {
  readonly specifiers: readonly string[];
  readonly buildMarketTools: readonly string[];
  readonly buildMarketAll: boolean;
  readonly climbsLevels: number;
  readonly usesCwdOrRepoPath: boolean;
  readonly hasDynamicImportExpr: boolean;
}

export interface PassCacheFile {
  readonly version: 1;
  readonly schema: string;
  readonly digests: readonly string[];
}

export interface DigestManifest {
  readonly version: 1;
  readonly schema: string;
  readonly head?: string;
  readonly tree?: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface TestTimingsFile {
  readonly version: 1;
  readonly timings: Readonly<Record<string, number>>;
}

function sha256Bytes(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256Pairs(tag: string, entries: readonly (readonly [string, string])[]): string {
  const h = createHash("sha256");
  h.update(`${CACHE_SCHEMA}\0${tag}\n`);
  for (const [k, v] of entries) {
    h.update(k);
    h.update("\0");
    h.update(v);
    h.update("\n");
  }
  return h.digest("hex");
}

function isWordChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

export function stripCommentsPreserveStrings(text: string): {
  readonly stripped: string;
  readonly codeWithoutStrings: string;
} {
  const len = text.length;
  const out: string[] = [];
  const bare: string[] = [];
  let lastSig = "";
  let lastWord = "";
  let i = 0;

  while (i < len) {
    const ch = text[i] ?? "";
    const next = text[i + 1] ?? "";

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && text[i] !== "\n") i++;
      out.push(" ");
      bare.push(" ");
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") {
          out.push("\n");
          bare.push("\n");
        }
        i++;
      }
      i += 2;
      out.push(" ");
      bare.push(" ");
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      let lit = quote;
      i++;
      while (i < len) {
        const c = text[i] ?? "";
        lit += c;
        i++;
        if (c === "\\") {
          if (i < len) {
            lit += text[i] ?? "";
            i++;
          }
          continue;
        }
        if (c === quote || c === "\n") break;
      }
      out.push(lit);
      bare.push('""');
      lastSig = quote;
      lastWord = "";
      continue;
    }

    if (ch === "`") {
      out.push("`");
      bare.push("`");
      i++;
      let depth = 0;
      while (i < len) {
        const c = text[i] ?? "";
        if (c === "\\") {
          out.push(c, text[i + 1] ?? "");
          bare.push("  ");
          i += 2;
          continue;
        }
        if (depth === 0 && c === "`") {
          out.push("`");
          bare.push("`");
          i++;
          break;
        }
        if (depth === 0 && c === "$" && text[i + 1] === "{") {
          depth = 1;
          out.push("${");
          bare.push("${");
          i += 2;
          continue;
        }
        if (depth > 0) {
          if (c === "{") depth++;
          else if (c === "}") depth--;
          out.push(c);
          bare.push(c);
          i++;
          continue;
        }
        out.push(c);
        bare.push(c === "\n" ? "\n" : " ");
        i++;
      }
      lastSig = "`";
      lastWord = "";
      continue;
    }

    if (ch === "/") {
      const canStartRegex = lastSig === "" || REGEX_PRECEDERS.has(lastSig) || REGEX_KEYWORDS.has(lastWord);
      if (canStartRegex) {
        let j = i + 1;
        let inClass = false;
        let validRegex = false;
        while (j < len) {
          const rc = text[j] ?? "";
          if (rc === "\n" || rc === "\r") break;
          if (rc === "\\") {
            j += 2;
            continue;
          }
          if (rc === "[") inClass = true;
          else if (rc === "]") inClass = false;
          else if (rc === "/" && !inClass) {
            validRegex = true;
            j++;
            while (j < len && isWordChar(text.charCodeAt(j))) j++;
            break;
          }
          j++;
        }
        if (validRegex) {
          out.push(" /rx/ ");
          bare.push(" /rx/ ");
          i = j;
          lastSig = "/";
          lastWord = "";
          continue;
        }
      }
    }

    if (isWordChar(text.charCodeAt(i))) {
      const start = i;
      while (i < len && isWordChar(text.charCodeAt(i))) i++;
      const word = text.slice(start, i);
      out.push(word);
      bare.push(word);
      lastWord = word;
      lastSig = word[word.length - 1] ?? "";
      continue;
    }

    out.push(ch);
    bare.push(ch);
    if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
      lastSig = ch;
      lastWord = "";
    }
    i++;
  }

  return { stripped: out.join(""), codeWithoutStrings: bare.join("") };
}

function unquoteLiteral(raw: string): string {
  const quote = raw[0];
  const inner = raw.slice(1, -1);
  if (quote === "`" && inner.includes("${")) return "";
  return inner.replace(/\\(.)/g, "$1");
}

export function packageNameOfSpecifier(specifier: string): string | undefined {
  const bare = specifier.split("?")[0] ?? "";
  if (bare === "" || bare.startsWith(".") || bare.startsWith("/") || bare.startsWith("node:") || bare.includes(":")) return undefined;
  const parts = bare.split("/");
  const name = bare.startsWith("@") ? `${parts[0]}/${parts[1] ?? ""}` : (parts[0] ?? "");
  if (name === "" || name.endsWith("/") || BUILTIN.has(name)) return undefined;
  return name;
}

export function scanModuleText(text: string): ScannedModule {
  const { stripped, codeWithoutStrings } = stripCommentsPreserveStrings(text);
  const specs = new Set<string>();
  let hasDynamicImportExpr = /\bimport\s*\(\s*(?!["'`])/.test(codeWithoutStrings);

  const fromRe = /\b(?:import|export)\b[^;]*?\bfrom\s*(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
  for (const m of stripped.matchAll(fromRe)) {
    const val = unquoteLiteral(`${m[1]}${m[2]}${m[1]}`);
    if (val !== "") specs.add(val);
  }

  const sideRe = /\bimport\s*(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
  for (const m of stripped.matchAll(sideRe)) {
    const val = unquoteLiteral(`${m[1]}${m[2]}${m[1]}`);
    if (val !== "") specs.add(val);
  }

  const dynRe = /\bimport\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
  for (const m of stripped.matchAll(dynRe)) {
    const val = unquoteLiteral(`${m[1]}${m[2]}${m[1]}`);
    if (val !== "") specs.add(val);
    else hasDynamicImportExpr = true;
  }

  const urlRe = /\bnew\s+URL\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1\s*,\s*import\.meta\.url\s*\)/g;
  for (const m of stripped.matchAll(urlRe)) {
    const val = unquoteLiteral(`${m[1]}${m[2]}${m[1]}`);
    if (val !== "") specs.add(val);
  }

  const reqRe = /(?:\brequire|\.resolve)\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1\s*\)/g;
  for (const m of stripped.matchAll(reqRe)) {
    const val = unquoteLiteral(`${m[1]}${m[2]}${m[1]}`);
    if (val !== "") specs.add(val);
  }

  const tools = new Set<string>();
  let buildMarketAll = /(?<!function\s+)\bbuildAll\s*\(/.test(stripped);
  for (const m of stripped.matchAll(/(?<!function\s+)\bbuildApp\s*\(\s*([^,)\r\n]+)/g)) {
    const arg = (m[1] ?? "").trim();
    const lit = /^(['"`])([a-z0-9-]+)\1$/.exec(arg);
    if (lit?.[2]) tools.add(lit[2]);
    else buildMarketAll = true;
  }

  let climbsLevels = 0;
  for (const m of stripped.matchAll(/(?:import\.meta\.(?:dirname|url)|__dirname)[^;\n]{0,160}/g)) {
    const seg = m[0];
    const dots = seg.match(/\.\./g);
    if (dots && dots.length > climbsLevels) climbsLevels = dots.length;
  }

  const nonImportLines = stripped
    .split("\n")
    .filter((l) => !/^\s*(?:import|export)\b/.test(l))
    .join("\n");
  const usesCwdOrRepoPath =
    /\bprocess\.cwd\s*\(/.test(nonImportLines) ||
    /(['"`])(?:apps|packages|market|vendor|scripts|deploy|\.github|docs)\//.test(nonImportLines);

  return {
    specifiers: [...specs],
    buildMarketTools: [...tools].sort(),
    buildMarketAll,
    climbsLevels,
    usesCwdOrRepoPath,
    hasDynamicImportExpr,
  };
}

interface RepoIndex {
  readonly fileHashes: Map<string, string>;
  readonly scanned: Map<string, ScannedModule>;
}

function walkRepo(root: string, relDir: string, fileHashes: Map<string, string>): void {
  const full = relDir === "" ? root : join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full)) {
    if (SKIP_DIRS.has(name)) continue;
    const rel = relDir === "" ? name : `${relDir}/${name}`;
    const st = statSync(join(root, rel), { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) walkRepo(root, rel, fileHashes);
    else if (st.isFile()) fileHashes.set(rel, sha256Bytes(readFileSync(join(root, rel))));
  }
}

function getScanned(root: string, relPath: string, index: RepoIndex): ScannedModule {
  const hit = index.scanned.get(relPath);
  if (hit) return hit;
  const text = readFileSync(join(root, relPath), "utf8");
  const mod = scanModuleText(text);
  index.scanned.set(relPath, mod);
  return mod;
}

function resolveRelativeFile(fromFile: string, specifier: string, fileHashes: ReadonlyMap<string, string>): string | undefined {
  const clean = (specifier.split("?")[0] ?? "").split("#")[0] ?? "";
  if (!clean.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(dirname(fromFile), clean));
  if (base.startsWith("..")) return undefined;
  if (fileHashes.has(base)) return base;

  const swapped = base.replace(/\.(mjs|cjs|jsx|js)$/, (ext) => {
    if (ext === ".mjs") return ".mts";
    if (ext === ".cjs") return ".cts";
    if (ext === ".jsx") return ".tsx";
    return ".ts";
  });
  if (swapped !== base && fileHashes.has(swapped)) return swapped;
  if (base.endsWith(".js") && fileHashes.has(`${base.slice(0, -3)}.tsx`)) return `${base.slice(0, -3)}.tsx`;

  for (const ext of [".ts", ".tsx", ".mts", ".js", ".mjs", ".json", "/index.ts", "/index.tsx", "/index.js"]) {
    const cand = `${base}${ext}`;
    if (fileHashes.has(cand)) return cand;
  }
  return undefined;
}

interface PkgManifestDir {
  readonly name: string;
  readonly dir: string;
  readonly manifest: Record<string, unknown>;
}

function exportTargetPath(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  const rec = entry as Record<string, unknown>;
  if (Object.hasOwn(rec, "import")) return exportTargetPath(rec.import);
  if (Object.hasOwn(rec, "default")) return exportTargetPath(rec.default);
  return undefined;
}

function resolveWorkspaceSubpathEntry(pkg: PkgManifestDir, specifier: string, fileHashes: ReadonlyMap<string, string>): string | undefined {
  const bare = (specifier.split("?")[0] ?? "").split("#")[0] ?? "";
  if (bare !== pkg.name && !bare.startsWith(`${pkg.name}/`)) return undefined;
  const subpath = bare === pkg.name ? "." : `./${bare.slice(pkg.name.length + 1)}`;
  const exportsField = pkg.manifest.exports;
  let rawTarget: string | undefined;
  if (typeof exportsField === "string") {
    if (subpath === ".") rawTarget = exportsField;
  } else if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) {
    const expRec = exportsField as Record<string, unknown>;
    if (Object.hasOwn(expRec, subpath)) {
      rawTarget = exportTargetPath(expRec[subpath]);
    } else if (subpath === ".") {
      rawTarget = exportTargetPath(expRec);
    }
  }
  if (!rawTarget?.startsWith("./")) return undefined;
  const resolved = resolveRelativeFile(`${pkg.dir}/package.json`, rawTarget, fileHashes);
  if (!resolved) return undefined;
  if (resolved.startsWith(`${pkg.dir}/dist/`) || resolved.startsWith(`${pkg.dir}/lib/`)) return undefined;
  return resolved;
}

interface PkgInfo {
  readonly name: string;
  readonly dir: string;
  readonly selfDigest: string;
  readonly ambientDigest: string;
  readonly testAssetsDigest: string;
  readonly directPkgDeps: Set<string>;
  readonly directScriptDeps: Set<string>;
}

export function computeAllTestDigests(root: string): Map<string, string> {
  const fileHashes = new Map<string, string>();
  walkRepo(root, "", fileHashes);
  const index: RepoIndex = { fileHashes, scanned: new Map() };

  const allSortedFiles = [...fileHashes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const repoTreeDigest = sha256Pairs("repo-tree", allSortedFiles);

  const globalEntries: [string, string][] = [];
  for (const f of GLOBAL_ROOT_FILES) {
    globalEntries.push([f, fileHashes.get(f) ?? "missing"]);
  }
  for (const [rel, hash] of allSortedFiles) {
    if (rel.startsWith("packages/locale/") || rel.startsWith("vectors/")) {
      globalEntries.push([rel, hash]);
    }
  }

  const pkgDirs: PkgManifestDir[] = [];
  for (const group of GROUPS) {
    const gp = join(root, group);
    if (!statSync(gp, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const sub of readdirSync(gp)) {
      const dir = `${group}/${sub}`;
      const pj = `${dir}/package.json`;
      if (!fileHashes.has(pj)) continue;
      const manifest = JSON.parse(readFileSync(join(root, pj), "utf8")) as Record<string, unknown>;
      if (typeof manifest.name === "string") pkgDirs.push({ name: manifest.name, dir, manifest });
    }
  }
  for (const { dir, manifest } of pkgDirs) {
    const pol = manifest.pol as { readonly name?: unknown; readonly title?: unknown; readonly summary?: unknown } | undefined;
    if (dir.startsWith("market/") && pol) globalEntries.push([`words:${dir}`, JSON.stringify([pol.name, pol.title, pol.summary])]);
  }
  const globalDigest = sha256Pairs("global", globalEntries);
  pkgDirs.sort((a, b) => b.dir.length - a.dir.length);
  const pkgDirByName = new Map(pkgDirs.map((p) => [p.name, p]));
  const knownPkgs = new Set(pkgDirs.map((p) => p.name));
  const marketPkgs = pkgDirs
    .filter((p) => p.dir.startsWith("market/"))
    .map((p) => p.name)
    .sort();
  const marketBySub = new Map(pkgDirs.filter((p) => p.dir.startsWith("market/")).map((p) => [p.dir.slice("market/".length), p.name]));

  const ownerOf = (relPath: string): { name: string; dir: string } | undefined =>
    pkgDirs.find((p) => relPath === p.dir || relPath.startsWith(`${p.dir}/`));

  const pkgFiles = new Map<string, [string, string][]>();
  const pkgAmbientFiles = new Map<string, [string, string][]>();
  const pkgTestAssets = new Map<string, [string, string][]>();
  const pkgSrcCode = new Map<string, string[]>();
  for (const p of pkgDirs) {
    pkgFiles.set(p.name, []);
    pkgAmbientFiles.set(p.name, []);
    pkgTestAssets.set(p.name, []);
    pkgSrcCode.set(p.name, []);
  }

  for (const [rel, hash] of allSortedFiles) {
    const owner = ownerOf(rel);
    if (!owner) continue;
    const inTest = rel.startsWith(`${owner.dir}/test/`);
    if (!inTest) {
      pkgFiles.get(owner.name)?.push([rel, hash]);
      if (CODE_RE.test(rel) && !rel.endsWith(".d.ts")) {
        pkgSrcCode.get(owner.name)?.push(rel);
      } else if (rel !== `${owner.dir}/package.json`) {
        pkgAmbientFiles.get(owner.name)?.push([rel, hash]);
      }
    } else if (!CODE_RE.test(rel)) {
      pkgTestAssets.get(owner.name)?.push([rel, hash]);
    }
  }

  const pkgs = new Map<string, PkgInfo>();
  for (const { name, dir, manifest } of pkgDirs) {
    const directPkgDeps = new Set<string>();
    const directScriptDeps = new Set<string>();
    for (const sec of DEP_SECTIONS) {
      const block = manifest[sec];
      if (block && typeof block === "object") {
        for (const dep of Object.keys(block as Record<string, unknown>)) {
          if (dep !== name && knownPkgs.has(dep)) directPkgDeps.add(dep);
        }
      }
    }
    for (const codeFile of pkgSrcCode.get(name) ?? []) {
      const mod = getScanned(root, codeFile, index);
      for (const spec of mod.specifiers) {
        const pkgDep = packageNameOfSpecifier(spec);
        if (pkgDep && pkgDep !== name && knownPkgs.has(pkgDep)) {
          directPkgDeps.add(pkgDep);
          continue;
        }
        const resolved = resolveRelativeFile(codeFile, spec, fileHashes);
        if (!resolved) continue;
        const targetOwner = ownerOf(resolved);
        if (targetOwner && targetOwner.name !== name) directPkgDeps.add(targetOwner.name);
        else if (!targetOwner) directScriptDeps.add(resolved);
      }
    }
    pkgs.set(name, {
      name,
      dir,
      selfDigest: sha256Pairs(`pkg:${name}`, pkgFiles.get(name) ?? []),
      ambientDigest: sha256Pairs(`pkg-ambient:${name}`, pkgAmbientFiles.get(name) ?? []),
      testAssetsDigest: sha256Pairs(`pkg-test-assets:${name}`, pkgTestAssets.get(name) ?? []),
      directPkgDeps,
      directScriptDeps,
    });
  }

  const closureCache = new Map<string, string>();
  const closureOfPkg = (startPkg: string): string => {
    const hit = closureCache.get(startPkg);
    if (hit !== undefined) return hit;
    const seenPkgs = new Set<string>();
    const seenExtraFiles = new Set<string>();
    const pkgQueue = [startPkg];
    const fileQueue: string[] = [];

    while (pkgQueue.length > 0 || fileQueue.length > 0) {
      while (pkgQueue.length > 0) {
        const cur = pkgQueue.pop() ?? "";
        if (seenPkgs.has(cur)) continue;
        seenPkgs.add(cur);
        const info = pkgs.get(cur);
        if (!info) continue;
        for (const d of info.directPkgDeps) if (!seenPkgs.has(d)) pkgQueue.push(d);
        for (const f of info.directScriptDeps) if (!seenExtraFiles.has(f)) fileQueue.push(f);
      }
      while (fileQueue.length > 0) {
        const f = fileQueue.pop() ?? "";
        if (seenExtraFiles.has(f)) continue;
        seenExtraFiles.add(f);
        if (!CODE_RE.test(f)) continue;
        const mod = getScanned(root, f, index);
        for (const spec of mod.specifiers) {
          const pkgDep = packageNameOfSpecifier(spec);
          if (pkgDep && knownPkgs.has(pkgDep) && !seenPkgs.has(pkgDep)) {
            pkgQueue.push(pkgDep);
            continue;
          }
          const resolved = resolveRelativeFile(f, spec, fileHashes);
          if (!resolved) continue;
          const targetOwner = ownerOf(resolved);
          if (targetOwner) {
            if (!seenPkgs.has(targetOwner.name)) pkgQueue.push(targetOwner.name);
          } else if (!seenExtraFiles.has(resolved)) {
            fileQueue.push(resolved);
          }
        }
      }
    }

    const pairs: [string, string][] = [];
    for (const p of [...seenPkgs].sort()) {
      pairs.push([`pkg:${p}`, pkgs.get(p)?.selfDigest ?? "missing"]);
    }
    for (const f of [...seenExtraFiles].sort()) {
      pairs.push([`file:${f}`, fileHashes.get(f) ?? "missing"]);
    }
    const digest = sha256Pairs(`closure:${startPkg}`, pairs);
    closureCache.set(startPkg, digest);
    return digest;
  };

  const testFiles: string[] = [];
  for (const [rel] of allSortedFiles) {
    const top = rel.split("/")[0] ?? "";
    if ((TEST_ROOTS as readonly string[]).includes(top) && TEST_RE.test(rel)) {
      testFiles.push(rel);
    }
  }

  const digests = new Map<string, string>();

  for (const testFile of testFiles) {
    const homeOwner = ownerOf(testFile);
    const depPkgs = new Set<string>();
    const ambientPkgs = new Set<string>();
    const ambientTestAssetPkgs = new Set<string>();
    const localFiles = new Set<string>();
    const visitedFiles = new Set<string>();
    const queue = [testFile];
    let repoWide = false;
    let importsBuildMarket = false;
    let buildAllMarkets = false;
    const marketTools = new Set<string>();

    while (queue.length > 0) {
      const cur = queue.pop() ?? "";
      if (visitedFiles.has(cur)) continue;
      visitedFiles.add(cur);
      localFiles.add(cur);

      if (!CODE_RE.test(cur) || !fileHashes.has(cur)) continue;
      const curOwner = ownerOf(cur);
      const mod = getScanned(root, cur, index);

      if (cur === "scripts/build-market.ts") {
        importsBuildMarket = true;
      } else if (!curOwner || cur.startsWith(`${curOwner.dir}/test/`)) {
        const depthInsideRoot = curOwner ? cur.slice(curOwner.dir.length + 1).split("/").length - 1 : cur.split("/").length - 1;
        if (mod.usesCwdOrRepoPath || mod.climbsLevels > depthInsideRoot) {
          repoWide = true;
        }
        if (mod.buildMarketAll) buildAllMarkets = true;
        for (const t of mod.buildMarketTools) marketTools.add(t);
      }

      if (mod.hasDynamicImportExpr) {
        if (curOwner) depPkgs.add(curOwner.name);
        else repoWide = true;
      }

      for (const spec of mod.specifiers) {
        const pkgDep = packageNameOfSpecifier(spec);
        if (pkgDep && knownPkgs.has(pkgDep)) {
          const targetPkg = pkgDirByName.get(pkgDep);
          const entryFile = targetPkg ? resolveWorkspaceSubpathEntry(targetPkg, spec, fileHashes) : undefined;
          if (entryFile) {
            if (pkgDep !== homeOwner?.name) ambientPkgs.add(pkgDep);
            if (!visitedFiles.has(entryFile)) queue.push(entryFile);
          } else {
            depPkgs.add(pkgDep);
          }
          continue;
        }
        const resolved = resolveRelativeFile(cur, spec, fileHashes);
        if (!resolved) continue;
        const targetOwner = ownerOf(resolved);
        if (targetOwner) {
          if (targetOwner.name !== homeOwner?.name) {
            ambientPkgs.add(targetOwner.name);
            if (resolved.startsWith(`${targetOwner.dir}/test/`)) ambientTestAssetPkgs.add(targetOwner.name);
          }
          if (!visitedFiles.has(resolved)) queue.push(resolved);
        } else {
          if (resolved === "scripts/build-market.ts") importsBuildMarket = true;
          if (!visitedFiles.has(resolved)) queue.push(resolved);
        }
      }
    }

    if (importsBuildMarket) {
      if (buildAllMarkets || marketTools.size === 0) {
        for (const mp of marketPkgs) depPkgs.add(mp);
      } else {
        for (const t of marketTools) {
          const mp = marketBySub.get(t);
          if (mp) depPkgs.add(mp);
          else repoWide = true;
        }
      }
    }

    const entries: [string, string][] = [["global", globalDigest]];
    if (repoWide) {
      entries.push(["repo", repoTreeDigest]);
    } else {
      if (homeOwner) {
        const homeInfo = pkgs.get(homeOwner.name);
        if (homeInfo) {
          entries.push([`home-self:${homeOwner.name}`, homeInfo.selfDigest]);
          entries.push([`home-assets:${homeOwner.name}`, homeInfo.testAssetsDigest]);
        }
      }
      for (const p of [...ambientPkgs].sort()) {
        if (depPkgs.has(p)) continue;
        const ambient = pkgs.get(p)?.ambientDigest;
        if (ambient) entries.push([`ambient:${p}`, ambient]);
      }
      for (const p of [...ambientTestAssetPkgs].sort()) {
        if (depPkgs.has(p)) continue;
        const assets = pkgs.get(p)?.testAssetsDigest;
        if (assets) entries.push([`test-assets:${p}`, assets]);
      }
      for (const p of [...depPkgs].sort()) {
        entries.push([`closure:${p}`, closureOfPkg(p)]);
        const assets = pkgs.get(p)?.testAssetsDigest;
        if (assets) entries.push([`test-assets:${p}`, assets]);
      }
      for (const f of [...localFiles].sort()) {
        entries.push([`local:${f}`, fileHashes.get(f) ?? "missing"]);
      }
    }
    digests.set(testFile, sha256Pairs(`test:${testFile}`, entries));
  }

  return digests;
}

export function loadPassSet(cacheFile: string): Set<string> {
  if (!statSync(cacheFile, { throwIfNoEntry: false })?.isFile()) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as Partial<PassCacheFile>;
    if (parsed.version !== 1 || parsed.schema !== CACHE_SCHEMA || !Array.isArray(parsed.digests)) return new Set();
    return new Set(parsed.digests.filter((d): d is string => typeof d === "string" && /^[0-9a-f]{64}$/.test(d)));
  } catch {
    return new Set();
  }
}

export function mergePassCache(
  existing: readonly string[],
  incoming: readonly string[],
  maxDigests: number = DEFAULT_MAX_DIGESTS,
): { readonly digests: string[]; readonly added: number } {
  const validExisting = existing.filter((d) => /^[0-9a-f]{64}$/.test(d));
  const validIncoming = incoming.filter((d) => /^[0-9a-f]{64}$/.test(d));
  const existingSet = new Set(validExisting);
  let added = 0;
  for (const d of validIncoming) {
    if (!existingSet.has(d)) {
      existingSet.add(d);
      added++;
    }
  }
  const incomingSet = new Set(validIncoming);
  const ordered = [...validExisting.filter((d) => !incomingSet.has(d)), ...new Set(validIncoming)];
  const trimmed = ordered.length > maxDigests ? ordered.slice(ordered.length - maxDigests) : ordered;
  return { digests: trimmed, added };
}

export function writePassCacheFile(cacheFile: string, incoming: readonly string[], maxDigests: number = DEFAULT_MAX_DIGESTS): number {
  let existing: string[] = [];
  if (statSync(cacheFile, { throwIfNoEntry: false })?.isFile()) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as Partial<PassCacheFile>;
      if (parsed.version === 1 && parsed.schema === CACHE_SCHEMA && Array.isArray(parsed.digests)) {
        existing = parsed.digests.filter((d): d is string => typeof d === "string");
      }
    } catch {
      existing = [];
    }
  }
  const { digests, added } = mergePassCache(existing, incoming, maxDigests);
  mkdirSync(dirname(cacheFile), { recursive: true });
  const out: PassCacheFile = { version: 1, schema: CACHE_SCHEMA, digests };
  writeFileSync(cacheFile, `${JSON.stringify(out)}\n`);
  return added;
}

export function buildDigestManifest(
  root: string,
  meta?: { readonly head?: string | undefined; readonly tree?: string | undefined },
): DigestManifest {
  if (meta?.head !== undefined && !FULL_SHA.test(meta.head)) {
    throw new Error(`Invalid --head SHA: ${meta.head}`);
  }
  if (meta?.tree !== undefined && !FULL_SHA.test(meta.tree)) {
    throw new Error(`Invalid --tree SHA: ${meta.tree}`);
  }
  const digests = computeAllTestDigests(root);
  return {
    version: 1,
    schema: CACHE_SCHEMA,
    ...(meta?.head !== undefined ? { head: meta.head } : {}),
    ...(meta?.tree !== undefined ? { tree: meta.tree } : {}),
    files: Object.fromEntries([...digests.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function loadTimingsFile(timingsFile: string): Record<string, number> {
  if (!statSync(timingsFile, { throwIfNoEntry: false })?.isFile()) return {};
  try {
    const parsed = JSON.parse(readFileSync(timingsFile, "utf8")) as Partial<TestTimingsFile>;
    if (parsed.version !== TIMINGS_VERSION || typeof parsed.timings !== "object" || parsed.timings === null) return {};
    const out: Record<string, number> = {};
    for (const [relPath, value] of Object.entries(parsed.timings)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        out[relPath] = Math.round(value);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function mergeTimings(
  existing: Readonly<Record<string, number>>,
  incoming: Readonly<Record<string, number>>,
  validFiles?: ReadonlySet<string>,
  alpha: number = TIMINGS_EMA_ALPHA,
): { readonly timings: Record<string, number>; readonly changed: boolean } {
  const merged: Record<string, number> = {};
  for (const [relPath, value] of Object.entries(existing)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
    if (validFiles !== undefined && !validFiles.has(relPath)) continue;
    merged[relPath] = Math.round(value);
  }
  for (const [relPath, value] of Object.entries(incoming)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
    if (validFiles !== undefined && !validFiles.has(relPath)) continue;
    const prev = merged[relPath];
    merged[relPath] = prev !== undefined ? Math.round(prev * (1 - alpha) + value * alpha) : Math.round(value);
  }
  const sortedEntries = Object.entries(merged).sort(([a], [b]) => a.localeCompare(b));
  const sorted = Object.fromEntries(sortedEntries);
  const existingKeys = Object.keys(existing);
  let changed = sortedEntries.length !== existingKeys.length;
  if (!changed) {
    for (const [relPath, value] of sortedEntries) {
      if (existing[relPath] !== value) {
        changed = true;
        break;
      }
    }
  }
  return { timings: sorted, changed };
}

export function writeTimingsFile(timingsFile: string, timings: Readonly<Record<string, number>>): void {
  const sorted = Object.fromEntries(
    Object.entries(timings)
      .filter(([, value]) => typeof value === "number" && Number.isFinite(value) && value >= 0)
      .map(([relPath, value]) => [relPath, Math.round(value)] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  mkdirSync(dirname(timingsFile), { recursive: true });
  const out: TestTimingsFile = { version: TIMINGS_VERSION, timings: sorted };
  writeFileSync(timingsFile, `${JSON.stringify(out)}\n`);
}

export function mergeTimingsDir(
  cacheFile: string,
  timingsDir: string | undefined,
  validFiles?: ReadonlySet<string>,
  alpha: number = TIMINGS_EMA_ALPHA,
): { readonly total: number; readonly measured: number; readonly changed: boolean } {
  const existing = loadTimingsFile(cacheFile);
  const incoming: Record<string, number> = {};
  let measured = 0;
  if (timingsDir && statSync(timingsDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(timingsDir).sort()) {
      if (!name.endsWith(".json")) continue;
      const shardTimings = loadTimingsFile(join(timingsDir, name));
      for (const [relPath, value] of Object.entries(shardTimings)) {
        incoming[relPath] = value;
        measured++;
      }
    }
  }
  const { timings, changed } = mergeTimings(existing, incoming, validFiles, alpha);
  const total = Object.keys(timings).length;
  if ((changed || (total > 0 && !statSync(cacheFile, { throwIfNoEntry: false })?.isFile())) && total > 0) {
    writeTimingsFile(cacheFile, timings);
  }
  return { total, measured, changed };
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const value = args[idx + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value after ${flag}`);
  return value;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const idxWrite = args.indexOf("--write-manifest");
  const idxRecord = args.indexOf("--record");
  const idxMergeManifest = args.indexOf("--merge-manifest");

  if (idxWrite !== -1) {
    const outPath = args[idxWrite + 1];
    if (!outPath) throw new Error("Missing path after --write-manifest");
    const head = flagValue(args, "--head");
    const tree = flagValue(args, "--tree");
    const manifest = buildDigestManifest(root, { head, tree });
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(manifest)}\n`);
    console.error(`test-cache: wrote ${Object.keys(manifest.files).length} test digest(s) to ${outPath}`);
    process.exit(0);
  }

  if (idxRecord !== -1) {
    const cachePath = args[idxRecord + 1];
    if (!cachePath) throw new Error("Missing path after --record");
    const timingsFile = flagValue(args, "--timings-file");
    const timingsDir = flagValue(args, "--timings-dir");
    const digests = computeAllTestDigests(root);
    const added = writePassCacheFile(cachePath, [...digests.values()]);
    let timingsChanged = false;
    if (timingsFile) {
      const merged = mergeTimingsDir(timingsFile, timingsDir, new Set(digests.keys()));
      timingsChanged = merged.changed;
      console.error(`test-cache: recorded ${digests.size} digest(s) (${added} new), ${merged.measured} timing(s) (${merged.total} total)`);
    } else {
      console.error(`test-cache: recorded ${digests.size} digest(s) (${added} new) in ${cachePath}`);
    }
    console.log(`changed=${added > 0 || timingsChanged ? "true" : "false"}`);
    process.exit(0);
  }

  if (idxMergeManifest !== -1) {
    const manifestPath = args[idxMergeManifest + 1];
    const cachePath = args[idxMergeManifest + 2];
    if (!manifestPath || !cachePath) throw new Error("Usage: --merge-manifest <manifest.json> <digests.json>");
    const timingsFile = flagValue(args, "--timings-file");
    const timingsDir = flagValue(args, "--timings-dir");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as DigestManifest;
    if (manifest.version !== 1 || manifest.schema !== CACHE_SCHEMA) {
      throw new Error(`Incompatible digest manifest schema: ${manifest.schema}`);
    }
    const incoming = Object.values(manifest.files);
    const added = writePassCacheFile(cachePath, incoming);
    let timingsChanged = false;
    if (timingsFile) {
      const merged = mergeTimingsDir(timingsFile, timingsDir, new Set(Object.keys(manifest.files)));
      timingsChanged = merged.changed;
      console.error(`test-cache: merged ${incoming.length} digest(s) (${added} new), ${merged.measured} timing(s) (${merged.total} total)`);
    } else {
      console.error(`test-cache: merged ${incoming.length} digest(s) (${added} new) into ${cachePath}`);
    }
    console.log(`changed=${added > 0 || timingsChanged ? "true" : "false"}`);
    process.exit(0);
  }

  const digests = computeAllTestDigests(root);
  console.log(`computed ${digests.size} test file digests`);
}
