// The sentences pol's own code says, read from the source as a script would:
// every `const tX = domain("…")` in a file, and every call `tX("…")` of it;
// and in an interface plugin (a src/client/ folder, or a package under
// packages/client/, all of whose src/ is its interface) that registers with
// `locale: "pol-…"`, every call `t("…")` of the `t` its components are given
// (a component registered with another locale says which in a line of its own:
// // The words of `t`: pol-embassy.), every `words.<domain>("…")` or
// `words["pol-…"]("…")` of the other domains it hands them, and of the words of
// another domain it is handed as `say`: `const tKiln = say("kiln")`, or
// `say("kiln")("…")` at once.
// The shell's test (apps/web/test/words-catalog.test.ts) checks them against
// V0.2's catalogue and the English pack; scripts/hant-words.ts writes their
// Traditional Chinese.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Where the shell and the plugins that came with pol say things. */
export const SOURCES = [
  "apps/web/src",
  // 护照, and its booklet in src/client (pol's words, and V0.2's passport sentences).
  "packages/app-passport/src",
  "packages/app-push/src",
  "packages/app-services/src",
  "packages/app-hall/src",
  "packages/app-workshop/src",
  // What the kernel and app-kit say when something is not done, as the views say an app's error (pol's words).
  "packages/locale/src/said",
  // Shared page helpers (backTitle, clockOf) on the React layer.
  "packages/ui/src",
  // The upgrade's guide, the view in the plugin's own package (pol's words, and the identity pages' sentences it keeps).
  "packages/upgrade/src/client",
  // The bar's way back, which the layout keeps with the addresses (V0.2's words); the page's name in the tab.
  "packages/client/ui-layout/src",
  // The shell's pages, each a row of its own (P1b): the city, the identity pages and 设置's 身份, the desktop, 日志 and
  // the page for an address that leads nowhere (pol's words, and V0.2's they keep).
  "packages/client/ui-city/src",
  "packages/client/ui-identity/src",
  "packages/client/ui-desk/src",
  "packages/client/ui-notes/src",
  // An installed app's page drawn from its data tree (a row of its own, ui-tree), and a resident's page at /@name
  // (garden's interface plugin).
  "packages/client/ui-tree/src",
  "packages/garden/src/client",
  // 日志's and 数据舱's pages, and their addresses under 设置's.
  "packages/app-log/src/client",
  "packages/app-vault/src/client",
];

export interface Said {
  readonly where: string;
  readonly domain: string;
  readonly src: string;
  readonly ctx: string;
}

/** The interface plugin a file is in: its src/client/ folder, or the src/ of a package under packages/client/. */
const pluginOf = (path: string): string | undefined =>
  /^(.*\/src\/client)\//.exec(path)?.[1] ?? /^(.*\/packages\/client\/[^/]+\/src)\//.exec(path)?.[1];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(path) ? [path] : [];
  });
}

const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;
const unquote = (s: string): string => JSON.parse(`"${s}"`) as string;

/** Every sentence said through a domain's t under these folders of the repository, with its context. */
export function shellWords(root: string, sources: readonly string[] = SOURCES): Said[] {
  const paths = sources.flatMap((dir) => files(join(root, dir)));
  // Sentences kept in a named constant (recovery.ts NOT_SAVED), which another file may import.
  const strings = new Map<string, string>();
  for (const path of paths) {
    for (const m of readFileSync(path, "utf8").matchAll(new RegExp(`const ([A-Z_]+) = ${STRING};`, "g"))) {
      strings.set(m[1] ?? "", unquote(m[2] ?? ""));
    }
  }
  // An interface plugin's components are given `t` for the domain its registration names (dsh's `locale`).
  const given = new Map<string, string>();
  for (const path of paths) {
    const client = pluginOf(path);
    const named = new RegExp(String.raw`\blocale: ${STRING}`).exec(readFileSync(path, "utf8"))?.[1];
    if (client && named?.startsWith("pol-")) given.set(client, unquote(named));
  }
  const said = (path: string): Said[] => {
    const text = readFileSync(path, "utf8");
    const domains = new Map<string, string>();
    const locale = given.get(pluginOf(path) ?? "");
    if (locale) domains.set("t", locale);
    const own = /^\s*\/\/ The words of `t`: ([\w-]+)\.$/m.exec(text)?.[1];
    if (own) domains.set("t", own);
    for (const m of text.matchAll(new RegExp(String.raw`const (\w+) = (?:domain|say)\(${STRING}\)`, "g")))
      domains.set(m[1] ?? "", unquote(m[2] ?? ""));
    // Said at once in the words handed in, say("kiln")("…"): the call's name is the whole of say("kiln").
    for (const [, named = ""] of text.matchAll(new RegExp(String.raw`\bsay\(${STRING}\)\(`, "g")))
      domains.set(`say\\(${JSON.stringify(named)}\\)`, unquote(named));
    const contexts = new Map<string, string>();
    for (const m of text.matchAll(new RegExp(String.raw`const (\w+) = \{ \$ctx: ${STRING} \}`, "g")))
      contexts.set(m[1] ?? "", unquote(m[2] ?? ""));
    const out: Said[] = [];
    // The words of another domain an interface plugin hands its components, by that domain's name:
    // words.os("返回桌面"), or words["pol-push"]("…") where the name is not an identifier.
    for (const named of [String.raw`\bwords\.(\w+)`, String.raw`\bwords\["(pol-[\w-]+)"\]`])
      for (const m of text.matchAll(new RegExp(String.raw`${named}\(\s*${STRING}\s*(?:,\s*(\{[^}]*\}))?`, "g"))) {
        const inline = new RegExp(String.raw`\$ctx: ${STRING}`).exec(m[3] ?? "");
        const line = text.slice(0, m.index).split("\n").length;
        out.push({
          where: `${relative(root, path)}:${line}`,
          domain: m[1] ?? "",
          src: unquote(m[2] ?? ""),
          ctx: inline ? unquote(inline[1] ?? "") : "",
        });
      }
    for (const [name, domain] of domains) {
      const call = new RegExp(String.raw`\b${name}\(\s*(?:${STRING}|([A-Z_]+))\s*(?:,\s*(\{[^}]*\}|[A-Z_]+))?`, "g");
      for (const m of text.matchAll(call)) {
        const src = m[1] !== undefined ? unquote(m[1]) : strings.get(m[2] ?? "");
        if (src === undefined) throw new Error(`${relative(root, path)}: ${name}(${m[2]}) is not a sentence written in the file`);
        const values = m[3] ?? "";
        const inline = new RegExp(String.raw`\$ctx: ${STRING}`).exec(values);
        const ctx = inline ? unquote(inline[1] ?? "") : (contexts.get(values) ?? "");
        const line = text.slice(0, m.index).split("\n").length;
        out.push({ where: `${relative(root, path)}:${line}`, domain, src, ctx });
      }
    }
    return out;
  };
  return paths.flatMap(said);
}
