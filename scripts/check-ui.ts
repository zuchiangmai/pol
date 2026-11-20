// The front end's standard, where a script can hold it (docs/前端质量标准.md,
// zumind 0160; dsh's packages/client/AGENTS.md is where most of it comes
// from). Each rule names the standard's item it holds. Code that came before
// the standard and is not rewritten yet is listed in check-ui-exempt.json:
// which file (or folder, ending in /), which rule, and why. That list only
// shrinks: an entry that origin/main's list does not have fails, and so does
// an entry that no longer matches anything (take it out). Code that moved
// says where it was (`was`): its entry is the one main's list has there, so a
// move is not a new entry; and the list is never longer than main's. Run by
// `npm run verify`.
//
//   node scripts/check-ui.ts

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const EXEMPT_FILE = "scripts/check-ui-exempt.json";

/** One entry of the list: a file, or a folder ending in "/", that breaks a rule for now, and why. */
export interface Exempt {
  readonly file: string;
  readonly rule: string;
  readonly why: string;
  /** Where the code was before it moved here: the files (or folders) under which main's list has it, for this rule. */
  readonly was?: string | readonly string[];
}

interface Source {
  /** Relative to the repository, with forward slashes. */
  readonly path: string;
  readonly text: string;
  /** A style sheet or the page's HTML, which only the rules on where styles are (`styles`) read. */
  readonly style?: boolean;
}

interface Rule {
  readonly id: string;
  /** The item of the standard it holds. */
  readonly item: string;
  readonly says: string;
  /** The files it reads. */
  readonly applies: (path: string) => boolean;
  /** Whether the file breaks it. */
  readonly breaks: (source: Source) => boolean;
  /** It reads the style sheets and the page's HTML (and only those); the other rules read code. */
  readonly styles?: boolean;
}

/** An interface plugin's folder: an app's or a core plugin's src/client/, or a package under packages/client/ (all of its src/ is its interface). */
const inClient = (path: string): boolean => /^(market|packages)\/[^/]+\/src\/client\//.test(path) || path.startsWith("packages/client/");
/** Where components are: the interface plugins, the views that came with pol and are not rewritten yet, the shell's pages. */
const inUi = (path: string): boolean => inClient(path) || path.startsWith("packages/ui/src/views/") || path.startsWith("apps/web/src/");
/** A component's file. */
const component = (path: string): boolean => inUi(path) && /\.(tsx|jsx|js)$/.test(path);
/**
 * Where the shell's pages are: the carrier, and the shell's interface plugins (packages/client), whose pages came out
 * of it. Not the look's row, which puts the page's sprites and colours in the document from its apply, as dsh's
 * ui-theme puts its global styles; nor a package's testing helper, which makes a test a box to mount the page in.
 */
const shellPage = (path: string): boolean =>
  path.startsWith("apps/web/src/") ||
  (path.startsWith("packages/client/") && !path.startsWith("packages/client/ui-theme/") && !path.endsWith("/src/testing.ts"));
/** The renderer's package: the one that joins ctx and React (dsh's ui-renderer). */
const renderer = (path: string): boolean => path.startsWith("packages/ui/");
/** An object layer: an app's or a core plugin's code that is not its interface. */
const objectLayer = (path: string): boolean =>
  /^(market|packages)\/[^/]+\/src\//.test(path) && !inClient(path) && !renderer(path) && !path.startsWith("packages/client/");

/** The text inside the parentheses that open at `from` (which is just after the "("). */
function inside(text: string, from: number): string {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return text.slice(from, i);
  }
  return text.slice(from);
}

const RULES: readonly Rule[] = [
  {
    id: "dom-query",
    item: "6",
    says: "a component asks the page for a node (document.querySelector, getElementById); use a ref",
    applies: component,
    breaks: ({ text }) => /document\.(querySelector|querySelectorAll|getElementById|getElementsBy)\b/.test(text),
  },
  {
    id: "inner-html",
    item: "6",
    says: "a component writes HTML as a string (innerHTML, outerHTML, insertAdjacentHTML)",
    applies: component,
    breaks: ({ text }) => /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\(/.test(text),
  },
  {
    id: "dangerous-html",
    item: "6",
    says: "dangerouslySetInnerHTML outside a listed exception that says how the HTML is made safe",
    applies: inUi,
    breaks: ({ text }) => text.includes("dangerouslySetInnerHTML"),
  },
  {
    id: "browser-in-component",
    item: "6",
    says: "a component calls the browser itself (fetch, localStorage, indexedDB, the camera); put it in the model or the plugin's apply",
    applies: component,
    breaks: ({ text }) => /\bfetch\(|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|getUserMedia|navigator\.connection/.test(text),
  },
  {
    id: "imperative-dom",
    item: "6",
    says: "a view works the DOM itself (cloneNode, addEventListener): React draws it, and a node is reached by a ref",
    applies: (path) => component(path) || (path.startsWith("packages/ui/src/views/") && path.endsWith(".ts")),
    breaks: ({ text }) => /\.cloneNode\(|\baddEventListener\(/.test(text),
  },
  {
    id: "self-subscribe",
    item: "7",
    says: "a component subscribes itself in useEffect (subscribe, watch, onBatch); take a hook from its props",
    applies: component,
    breaks: ({ text }) => {
      for (const m of text.matchAll(/useEffect\(/g)) {
        if (/\.(subscribe|watch|onBatch)\(|\bonBatch\(/.test(inside(text, (m.index ?? 0) + m[0].length))) return true;
      }
      return false;
    },
  },
  {
    id: "sync-store",
    item: "7",
    says: "useSyncExternalStore outside @pol/ui: hooks are made from sources by the renderer",
    applies: (path) => !renderer(path),
    breaks: ({ text }) => text.includes("useSyncExternalStore"),
  },
  {
    id: "old-tick",
    item: "7",
    says: "useTick or useFacts: V0.2's way to redraw on any change",
    applies: inUi,
    breaks: ({ text }) => /\buse(Tick|Facts)\(/.test(text),
  },
  {
    id: "js-in-client",
    item: "5",
    says: "a .js or .jsx file in an interface plugin; write .ts and .tsx",
    applies: inClient,
    breaks: ({ path }) => /\.(js|jsx)$/.test(path),
  },
  {
    id: "dsh-import",
    item: "3",
    says: "dsh's packages imported outside @pol/ui",
    applies: (path) => !renderer(path),
    breaks: ({ text }) => /from\s+["']@deepseek-ai\/dsh-client-/.test(text) || /import\(\s*["']@deepseek-ai\/dsh-client-/.test(text),
  },
  {
    id: "react-in-object",
    item: "2",
    says: "an object layer imports React",
    applies: objectLayer,
    breaks: ({ text }) => /from\s+["'](react|react-dom)(\/[^"']*)?["']/.test(text),
  },
  {
    id: "web-page",
    item: "4",
    says: "apps/web is the carrier and holds the start only; pages and their parts go into packages",
    applies: (path) => path.startsWith("apps/web/src/") && /\.(ts|tsx|js|jsx)$/.test(path) && !/\.d\.ts$/.test(path),
    breaks: ({ path }) => path !== "apps/web/src/main.ts",
  },
  {
    id: "web-style",
    item: "27",
    says: "apps/web holds no page style: a package's styles are imported by its own interface, shared ones from @pol/ui-kit, @pol/ui-layout or @pol/ui-theme",
    styles: true,
    applies: (path) => path === "apps/web/index.html" || (path.startsWith("apps/web/src/") && path.endsWith(".css")),
    breaks: ({ path, text }) => path.endsWith(".css") || /<link\b[^>]*rel=["']?stylesheet/i.test(text),
  },
  {
    id: "hand-dom",
    item: "4",
    says: "a page made by hand with the DOM in the shell (createElement, replaceChildren): React draws it",
    applies: shellPage,
    breaks: ({ text }) => /document\.createElement\(|\.replaceChildren\(|\bh\(\s*["'`]/.test(text),
  },
  {
    id: "root-entry",
    item: "16",
    says: "something registers into root: only the layout plugin (dsh's ui-layout) occupies it",
    applies: (path) => !path.startsWith("packages/client/ui-layout/"),
    breaks: ({ text }) => /register\(\s*\{\s*name:\s*["']root["']/.test(text),
  },
  {
    id: "sheet-html",
    item: "9",
    says: "os.sheet(html): a sheet made of HTML; use the parts library's Sheet",
    applies: (path) => !path.startsWith("packages/ui/src/os.ts"),
    breaks: ({ text }) => /\bos\.sheet\(|\.sheet\(\s*`/.test(text),
  },
  {
    id: "view-os",
    item: "6",
    says: "a view given `os` (ViewOs): the shell's handle in a component's props",
    applies: (path) => path !== "packages/ui/src/os.ts",
    breaks: ({ text }) => /\bViewOs\b|\bosFor\(/.test(text),
  },
  {
    id: "render-view",
    item: "16",
    says: "renderView: a data tree drawn with the DOM; it is TreeView's (P5)",
    applies: (path) => path !== "packages/device/src/render.ts",
    breaks: ({ text }) => /\brenderView\(|\bredrawInto\(/.test(text),
  },
  {
    id: "isolated-slots",
    item: "16",
    says: "ctx.isolate(\"slots\"): dsh's registry is the root's",
    applies: () => true,
    breaks: ({ text }) => /isolate\(\s*["']slots["']/.test(text),
  },
  {
    id: "ctx-ui",
    item: "16",
    says: "ctx.ui (UiService): the React layer's one class for many things, split up in P1",
    applies: (path) => !path.startsWith("packages/ui/src/"),
    breaks: ({ text }) => /\bctx\.ui\b|get\(\s*["']ui["']\s*\)/.test(text),
  },
];

const SKIP = new Set(["node_modules", "dist", "test", "l10n", "vendor"]);

function sources(root: string, dir: string, out: Source[] = []): Source[] {
  for (const name of readdirSync(join(root, dir))) {
    if (SKIP.has(name)) continue;
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) sources(root, path, out);
    else if (/\.(ts|tsx|js|jsx)$/.test(name) && !name.endsWith(".d.ts")) out.push({ path, text: readFileSync(join(root, path), "utf8") });
  }
  return out;
}

/** The carrier's style sheets and its page, which the rules on where styles are read. */
function styleSources(root: string): Source[] {
  const out: Source[] = [];
  const page = join(root, "apps/web/index.html");
  if (statSync(page, { throwIfNoEntry: false })?.isFile())
    out.push({ path: "apps/web/index.html", text: readFileSync(page, "utf8"), style: true });
  const src = join(root, "apps/web/src");
  if (!statSync(src, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(src))
    if (name.endsWith(".css")) out.push({ path: `apps/web/src/${name}`, text: readFileSync(join(src, name), "utf8"), style: true });
  return out;
}

function packagesIn(root: string, group: string): string[] {
  if (!statSync(join(root, group), { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(join(root, group))
    .filter((name) => statSync(join(root, group, name, "src"), { throwIfNoEntry: false })?.isDirectory())
    .map((name) => `${group}/${name}/src`);
}

/** The list as a branch's tree holds it; undefined when that tree has none. */
export function listAt(root: string, ref: string): Exempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    );
  } catch {
    return undefined;
  }
}

const covers = (entry: Exempt, path: string, rule: string): boolean =>
  entry.rule === rule && (entry.file.endsWith("/") ? path.startsWith(entry.file) : path === entry.file);

/**
 * What breaks the standard in the repository at `root`, unlisted; and what is wrong with the list: an entry that
 * breaks nothing any more, one with no why, and one that `before` (origin/main's list) does not have.
 */
export function check(root: string, before: readonly Exempt[] | undefined): string[] {
  const problems: string[] = [];
  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as Exempt[];
  const files = ["apps", "packages", "packages/client", "market"]
    .flatMap((group) => packagesIn(root, group))
    .flatMap((dir) => sources(root, dir))
    .concat(styleSources(root));
  const used = new Set<Exempt>();
  for (const source of files) {
    for (const rule of RULES) {
      if (rule.styles !== source.style || !rule.applies(source.path) || !rule.breaks(source)) continue;
      // A file's own entry first, then its folder's.
      const entry = exempt.find((e) => e.rule === rule.id && e.file === source.path) ?? exempt.find((e) => covers(e, source.path, rule.id));
      if (entry) used.add(entry);
      else problems.push(`${source.path}: ${rule.id} (standard ${rule.item}): ${rule.says}`);
    }
  }
  for (const entry of exempt) {
    if (!RULES.some((r) => r.id === entry.rule)) problems.push(`${EXEMPT_FILE}: ${entry.file} names no rule called ${entry.rule}`);
    else if (!used.has(entry)) problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) breaks it no more: take the entry out`);
    if (entry.why.trim() === "") problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) says no why`);
  }
  // The list only shrinks: what main's list does not have is not listed here, unless it is code main's list has where it
  // was before it moved; and it is no longer than main's. (No list on main: this is the first.)
  if (before) {
    for (const entry of exempt) {
      const places = [entry.file, ...(entry.was === undefined ? [] : typeof entry.was === "string" ? [entry.was] : entry.was)];
      if (!before.some((b) => b.rule === entry.rule && places.includes(b.file))) {
        problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) is not in origin/main's list; the list only shrinks`);
      }
    }
    if (exempt.length > before.length) {
      problems.push(`${EXEMPT_FILE}: ${exempt.length} entries, origin/main's has ${before.length}; the list only shrinks`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const problems = check(root, listAt(root, "origin/main"));
  for (const problem of problems) console.error(`BAD ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  the front end's standard holds where it is checked (${EXEMPT_FILE} lists what came before it)`);
}
