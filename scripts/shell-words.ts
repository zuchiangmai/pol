import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Where the shell and the plugins that came with pol say things. */
export const SOURCES = [
  "apps/web/src",
  "packages/app-passport/src",
  "packages/app-push/src",
  "packages/app-services/src",
  "packages/app-hall/src",
  "packages/app-workshop/src",
  "packages/locale/src/said",
  "packages/ui/src",
  "packages/upgrade/src/client",
  "packages/client/ui-layout/src",
  "packages/client/ui-city/src",
  "packages/client/ui-identity/src",
  "packages/client/ui-desk/src",
  "packages/client/ui-widgets/src",
  "packages/client/ui-kit/src",
  "packages/client/ui-notes/src",
  "packages/client/ui-tree/src",
  "packages/device/src",
  "packages/garden/src/client",
  "packages/app-log/src",
  "packages/app-vault/src",
];

export interface Said {
  readonly where: string;
  readonly domain: string;
  readonly src: string;
  readonly ctx: string;
}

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
  const strings = new Map<string, string>();
  for (const path of paths) {
    for (const m of readFileSync(path, "utf8").matchAll(new RegExp(`const ([A-Z_]+) = ${STRING};`, "g"))) {
      strings.set(m[1] ?? "", unquote(m[2] ?? ""));
    }
  }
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
    for (const [, named = ""] of text.matchAll(new RegExp(String.raw`\bsay\(${STRING}\)\(`, "g")))
      domains.set(`say\\(${JSON.stringify(named)}\\)`, unquote(named));
    const contexts = new Map<string, string>();
    for (const m of text.matchAll(new RegExp(String.raw`const (\w+) = \{ \$ctx: ${STRING} \}`, "g")))
      contexts.set(m[1] ?? "", unquote(m[2] ?? ""));
    const out: Said[] = [];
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
