import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

/** Structured diagnostic emitted by `checkDocs`. */
export interface DocProblem {
  readonly rule: "claude-pointer" | "doc-link" | "doc-path" | "tombstone-term" | "doc-set-sync";
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly message: string;
  readonly fix: string;
}

interface TombstoneRule {
  readonly pattern: RegExp;
  readonly label: string;
  readonly fix: string;
}

const TOMBSTONE_RULES: readonly TombstoneRule[] = [
  {
    pattern: /\bctx\.views\.show\b/,
    label: "retired API 'ctx.views.show'",
    fix: 'Use ctx.provide("model.<name>", model) for pol-shipped apps or views.register("app.page", ...) for third-party data-tree apps.',
  },
  {
    pattern: /\bUiService\b/,
    label: "retired class 'UiService'",
    fix: "Reference SlotRegistry on ctx.slots and ViewService on ctx.views instead of the retired UiService.",
  },
  {
    pattern: /\bctx\.ui\.[A-Za-z]/,
    label: "retired API 'ctx.ui.*'",
    fix: "Use ctx.slots (SlotRegistry) for React slot registration instead of the retired ctx.ui.",
  },
  {
    pattern: /\bSES compartments?\b|\blockdown\s*\(/,
    label: "retired SES compartment instruction",
    fix: "Document pol's two-tier isolation ([no-market-ambient] AST gate + opaque Worker sandbox) instead of SES.",
  },
  {
    pattern: /每人一个记录库|每人一个\s*SQLite/,
    label: "retired per-person host SQLite description",
    fix: "Reference the unified host.sqlite record store instead of per-person SQLite files.",
  },
];

const REPO_PATH_PREFIX = /^(?:apps|packages|market|scripts|docs|vendor|\.agents)\//;
const PLACEHOLDER_CHARS = /[*<>{}[\]()…\s]|\.\.\./;

function formatProblem(p: DocProblem): string {
  return `[${p.rule}] ${p.file}:${p.line}:${p.col} — ${p.message}\n  Fix: ${p.fix}`;
}

function listDocFiles(root: string): string[] {
  const fixed = [
    "AGENTS.md",
    "ARCHITECTURE.md",
    "CONTRIBUTING.md",
    "market/README.md",
    "packages/ui/README.md",
    "packages/host/SERVICES.md",
  ];
  const out: string[] = [];
  for (const rel of fixed) {
    if (statSync(join(root, rel), { throwIfNoEntry: false })?.isFile()) out.push(rel);
  }
  const docsDir = join(root, "docs");
  if (statSync(docsDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(docsDir).sort()) {
      if (name.endsWith(".md")) out.push(`docs/${name}`);
    }
  }
  const skillsDir = join(root, ".agents/skills");
  if (statSync(skillsDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(skillsDir).sort()) {
      const rel = `.agents/skills/${name}/SKILL.md`;
      if (statSync(join(root, rel), { throwIfNoEntry: false })?.isFile()) out.push(rel);
    }
  }
  return out;
}

function githubSlug(heading: string): string {
  const stripped = heading
    .trim()
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .toLowerCase();
  return stripped
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

function collectMarkdownAnchors(markdown: string): ReadonlySet<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  let fence = "";
  for (const rawLine of markdown.split("\n")) {
    const trimmed = rawLine.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      if (fence === "") fence = marker.slice(0, 3);
      else if (trimmed.startsWith(fence)) fence = "";
      continue;
    }
    if (fence !== "") continue;
    const h = /^#{1,6}\s+(.+?)\s*$/.exec(trimmed);
    if (!h?.[1]) continue;
    const base = githubSlug(h[1]);
    if (!base) continue;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function parseFrontmatter(text: string): ReadonlyMap<string, string> | undefined {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return undefined;
  const end = lines.indexOf("---", 1);
  if (end === -1) return undefined;
  const map = new Map<string, string>();
  let currentKey = "";
  let currentVal: string[] = [];
  const flush = (): void => {
    if (currentKey !== "") map.set(currentKey, currentVal.join(" ").trim());
    currentKey = "";
    currentVal = [];
  };
  for (let i = 1; i < end; i++) {
    const line = lines[i] ?? "";
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv?.[1]) {
      flush();
      currentKey = kv[1];
      const rest = (kv[2] ?? "").trim();
      if (rest !== ">" && rest !== ">-" && rest !== "|" && rest !== "|-") {
        currentVal.push(rest.replace(/^["']|["']$/g, ""));
      }
    } else if (currentKey !== "" && /^\s+/.test(line)) {
      currentVal.push(line.trim());
    }
  }
  flush();
  return map;
}

function stripInlineCode(line: string): string {
  return line.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
}

function pathExistsInRepo(root: string, candidate: string): boolean {
  const cleaned = candidate.replace(/:[0-9]+(?::[0-9]+)?$/, "").replace(/[.,;:]$/, "");
  if (cleaned === "") return true;
  const full = join(root, cleaned);
  if (existsSync(full)) return true;
  if (existsSync(`${full}.ts`) || existsSync(`${full}.tsx`) || existsSync(join(full, "index.ts"))) return true;
  return false;
}

/** Validates documentation links, inline repo paths, retired tombstone terms, and gate/skill set parity under `root`. */
export function checkDocs(root: string): DocProblem[] {
  const problems: DocProblem[] = [];

  const claudePath = join(root, "CLAUDE.md");
  if (!statSync(claudePath, { throwIfNoEntry: false })?.isFile()) {
    problems.push({
      rule: "claude-pointer",
      file: "CLAUDE.md",
      line: 1,
      col: 1,
      message: "CLAUDE.md is missing",
      fix: "Create CLAUDE.md containing '@AGENTS.md' so Claude Code and AGENTS harnesses read a single source of truth.",
    });
  } else {
    const claudeText = readFileSync(claudePath, "utf8").trim();
    if (claudeText !== "@AGENTS.md") {
      problems.push({
        rule: "claude-pointer",
        file: "CLAUDE.md",
        line: 1,
        col: 1,
        message: `CLAUDE.md must delegate to '@AGENTS.md' (found '${claudeText.slice(0, 40)}')`,
        fix: "Replace CLAUDE.md contents with '@AGENTS.md' and keep repository rules in AGENTS.md.",
      });
    }
  }

  const anchorCache = new Map<string, ReadonlySet<string>>();
  const anchorsFor = (absFile: string): ReadonlySet<string> => {
    const cached = anchorCache.get(absFile);
    if (cached) return cached;
    const computed = collectMarkdownAnchors(readFileSync(absFile, "utf8"));
    anchorCache.set(absFile, computed);
    return computed;
  };

  const docFiles = listDocFiles(root);
  for (const relFile of docFiles) {
    const text = readFileSync(join(root, relFile), "utf8");
    const lines = text.split("\n");
    let fence = "";

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx] ?? "";
      const lineNo = idx + 1;
      const trimmed = line.trimStart();
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (fenceMatch) {
        const marker = fenceMatch[1] ?? "";
        if (fence === "") fence = marker.slice(0, 3);
        else if (trimmed.startsWith(fence)) fence = "";
        continue;
      }
      if (fence !== "") continue;

      for (const tomb of TOMBSTONE_RULES) {
        const hit = tomb.pattern.exec(line);
        if (hit) {
          problems.push({
            rule: "tombstone-term",
            file: relFile,
            line: lineNo,
            col: hit.index + 1,
            message: `doc contains ${tomb.label}`,
            fix: tomb.fix,
          });
        }
      }

      const withoutCode = stripInlineCode(line);
      const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
      for (let m = linkRe.exec(withoutCode); m !== null; m = linkRe.exec(withoutCode)) {
        const rawTarget = (m[1] ?? "").trim();
        if (
          rawTarget === "" ||
          rawTarget.startsWith("http://") ||
          rawTarget.startsWith("https://") ||
          rawTarget.startsWith("mailto:") ||
          rawTarget.includes("<") ||
          rawTarget.includes(">")
        ) {
          continue;
        }
        const hashIdx = rawTarget.indexOf("#");
        const pathPart = hashIdx === -1 ? rawTarget : rawTarget.slice(0, hashIdx);
        const anchorPart = hashIdx === -1 ? "" : decodeURIComponent(rawTarget.slice(hashIdx + 1));
        const targetAbs = pathPart === "" ? join(root, relFile) : normalize(join(root, dirname(relFile), pathPart));
        if (!existsSync(targetAbs)) {
          const wantedRel = relative(root, targetAbs);
          problems.push({
            rule: "doc-link",
            file: relFile,
            line: lineNo,
            col: m.index + 1,
            message: `broken relative link '${rawTarget}' (missing '${wantedRel}')`,
            fix: `Update '${rawTarget}' in ${relFile} to an existing file or directory path.`,
          });
          continue;
        }
        if (anchorPart !== "" && targetAbs.endsWith(".md") && statSync(targetAbs).isFile()) {
          const anchors = anchorsFor(targetAbs);
          if (!anchors.has(anchorPart.toLowerCase())) {
            problems.push({
              rule: "doc-link",
              file: relFile,
              line: lineNo,
              col: m.index + 1,
              message: `broken heading anchor '#${anchorPart}' in link '${rawTarget}'`,
              fix: `Update '#${anchorPart}' in ${relFile} to match an actual heading in ${relative(root, targetAbs)}.`,
            });
          }
        }
      }

      const codeRe = /`([^`]+)`/g;
      for (let c = codeRe.exec(line); c !== null; c = codeRe.exec(line)) {
        const span = (c[1] ?? "").trim();
        if (!REPO_PATH_PREFIX.test(span) || PLACEHOLDER_CHARS.test(span)) continue;
        if (!pathExistsInRepo(root, span)) {
          problems.push({
            rule: "doc-path",
            file: relFile,
            line: lineNo,
            col: c.index + 1,
            message: `inline repository path '${span}' does not exist`,
            fix: `Update '${span}' in ${relFile} to the current path or remove backticks if referring to an external repo.`,
          });
        }
      }
    }
  }

  const agentsPath = join(root, "AGENTS.md");
  const contributingPath = join(root, "CONTRIBUTING.md");
  const archPath = join(root, "ARCHITECTURE.md");
  const pkgPath = join(root, "package.json");
  const agentsText = statSync(agentsPath, { throwIfNoEntry: false })?.isFile() ? readFileSync(agentsPath, "utf8") : "";
  const contributingText = statSync(contributingPath, { throwIfNoEntry: false })?.isFile() ? readFileSync(contributingPath, "utf8") : "";
  const archText = statSync(archPath, { throwIfNoEntry: false })?.isFile() ? readFileSync(archPath, "utf8") : "";

  const scriptsDir = join(root, "scripts");
  if (statSync(scriptsDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(scriptsDir).sort()) {
      if (!/^check-.*-exempt\.json$/.test(name)) continue;
      const rel = `scripts/${name}`;
      if (agentsText !== "" && !agentsText.includes(rel)) {
        problems.push({
          rule: "doc-set-sync",
          file: "AGENTS.md",
          line: 1,
          col: 1,
          message: `exemption ratchet '${rel}' is missing from AGENTS.md`,
          fix: `List '${rel}' among the monotonic exemption files in AGENTS.md.`,
        });
      }
      if (contributingText !== "" && !contributingText.includes(rel)) {
        problems.push({
          rule: "doc-set-sync",
          file: "CONTRIBUTING.md",
          line: 1,
          col: 1,
          message: `exemption ratchet '${rel}' is missing from CONTRIBUTING.md`,
          fix: `List '${rel}' among the monotonic exemption files in CONTRIBUTING.md.`,
        });
      }
    }
  }

  const skillsDir = join(root, ".agents/skills");
  if (statSync(skillsDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const dirName of readdirSync(skillsDir).sort()) {
      const skillRel = `.agents/skills/${dirName}/SKILL.md`;
      const skillAbs = join(root, skillRel);
      if (!statSync(skillAbs, { throwIfNoEntry: false })?.isFile()) continue;
      const fm = parseFrontmatter(readFileSync(skillAbs, "utf8"));
      if (!fm) {
        problems.push({
          rule: "doc-set-sync",
          file: skillRel,
          line: 1,
          col: 1,
          message: "SKILL.md is missing YAML frontmatter",
          fix: `Add '---\\nname: ${dirName}\\ndescription: ...\\n---' at line 1 of ${skillRel}.`,
        });
      } else {
        const fmName = fm.get("name") ?? "";
        const fmDesc = fm.get("description") ?? "";
        if (fmName !== dirName) {
          problems.push({
            rule: "doc-set-sync",
            file: skillRel,
            line: 2,
            col: 1,
            message: `skill frontmatter name '${fmName}' does not match directory '${dirName}'`,
            fix: `Set 'name: ${dirName}' in ${skillRel}.`,
          });
        }
        if (fmDesc.length === 0 || fmDesc.length > 600) {
          problems.push({
            rule: "doc-set-sync",
            file: skillRel,
            line: 3,
            col: 1,
            message: `skill frontmatter description length (${fmDesc.length}) must be between 1 and 600 characters`,
            fix: `Write a concise third-person trigger description (<= 600 chars) in ${skillRel}.`,
          });
        }
      }
      if (contributingText !== "" && !contributingText.includes(dirName)) {
        problems.push({
          rule: "doc-set-sync",
          file: "CONTRIBUTING.md",
          line: 1,
          col: 1,
          message: `workflow skill '${dirName}' is not listed in CONTRIBUTING.md`,
          fix: `Add '${dirName}' (.agents/skills/${dirName}/SKILL.md) to the Agent skills section of CONTRIBUTING.md.`,
        });
      }
    }
  }

  if (statSync(pkgPath, { throwIfNoEntry: false })?.isFile()) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Readonly<Record<string, string>> };
    const scripts = pkg.scripts ?? {};
    const verifyStatic = scripts["verify:static"] ?? "";
    for (const key of Object.keys(scripts).sort()) {
      if (!key.startsWith("check:")) continue;
      if (!verifyStatic.includes(`npm run ${key}`)) {
        problems.push({
          rule: "doc-set-sync",
          file: "package.json",
          line: 1,
          col: 1,
          message: `gate script '${key}' is not wired into 'verify:static'`,
          fix: `Add '&& npm run ${key}' to 'verify:static' in package.json.`,
        });
      }
      if (archText !== "" && !archText.includes(`npm run ${key}`)) {
        problems.push({
          rule: "doc-set-sync",
          file: "ARCHITECTURE.md",
          line: 1,
          col: 1,
          message: `gate script 'npm run ${key}' is missing from ARCHITECTURE.md Automated gates`,
          fix: `Add a row for 'npm run ${key}' to the Automated gates table in ARCHITECTURE.md.`,
        });
      }
    }
  }

  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const problems = checkDocs(root);
  for (const p of problems) console.error(formatProblem(p));
  if (problems.length > 0) process.exit(1);
  console.log("ok  documentation links, paths, tombstones, and gate/skill tables hold");
}
