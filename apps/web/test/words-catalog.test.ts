// The shell's words against V0.2's catalogue (packages/ui words.ts): a
// sentence said in one of V0.2's domains must be in V0.2's catalogue under
// that domain, with the same context, or its translations are silently lost;
// a sentence of pol's own lives in a domain named pol-… and has its English in
// the built-in pack. Read from the source, as a script would: every
// `const tX = domain("…")` in a file, and every call `tX("…")` of it.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";
import { check, hashId } from "../../../packages/ui/src/v02/lib/i18n.js";
import { V02_APPS } from "../src/shell/addresses.ts";

const root = new URL("../../..", import.meta.url).pathname;
const l10n = join(root, "packages/ui/src/v02/l10n");
type Catalog = Record<string, Record<string, { s: string; ctx?: string }>>;
const catalog = JSON.parse(readFileSync(join(l10n, "catalog.json"), "utf8")) as Catalog;
const english = JSON.parse(readFileSync(join(l10n, "packs/en.json"), "utf8")) as Record<string, Record<string, string>>;

/** Where the shell and the plugins that came with pol say things (packages/app-workshop is not done yet). */
const SOURCES = [
  "apps/web/src",
  "packages/app-passport/src",
  "packages/app-push/src",
  "packages/app-services/src",
  "packages/app-hall/src",
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") ? [path] : [];
  });
}

const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;
const unquote = (s: string): string => JSON.parse(`"${s}"`) as string;

interface Said {
  readonly where: string;
  readonly domain: string;
  readonly src: string;
  readonly ctx: string;
}

const paths = SOURCES.flatMap((dir) => files(join(root, dir)));
/** Sentences kept in a named constant (recovery.ts NOT_SAVED), which another file may import. */
const strings = new Map<string, string>();
for (const path of paths) {
  for (const m of readFileSync(path, "utf8").matchAll(new RegExp(String.raw`const ([A-Z_]+) = ${STRING};`, "g"))) {
    strings.set(m[1] ?? "", unquote(m[2] ?? ""));
  }
}

/** Every sentence a file says through a domain's t, with its context. */
function said(path: string): Said[] {
  const text = readFileSync(path, "utf8");
  const domains = new Map<string, string>();
  for (const m of text.matchAll(new RegExp(String.raw`const (\w+) = domain\(${STRING}\)`, "g")))
    domains.set(m[1] ?? "", unquote(m[2] ?? ""));
  const contexts = new Map<string, string>();
  for (const m of text.matchAll(new RegExp(String.raw`const (\w+) = \{ \$ctx: ${STRING} \}`, "g")))
    contexts.set(m[1] ?? "", unquote(m[2] ?? ""));
  const out: Said[] = [];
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
}

const all = paths.flatMap(said);

test("the shell says its sentences through domains: V0.2's, or pol's own named pol-…", () => {
  expect(all.length).toBeGreaterThan(300);
  const strays = all.filter((s) => !s.domain.startsWith("pol-") && !(s.domain in catalog));
  expect(strays.map((s) => `${s.where} ${s.domain}`)).toEqual([]);
});

test("every sentence said in a V0.2 domain is in V0.2's catalogue there, with the same context", () => {
  const lost = all.filter((s) => !s.domain.startsWith("pol-") && catalog[s.domain]?.[hashId(s.src, s.ctx)]?.s !== s.src);
  expect(lost.map((s) => `${s.where} ${s.domain} ${s.src}${s.ctx ? ` [${s.ctx}]` : ""}`)).toEqual([]);
});

test("every sentence of pol's own has its English, with the same placeholders", () => {
  const missing = all
    .filter((s) => s.domain.startsWith("pol-"))
    .filter((s) => {
      const text = english[s.domain]?.[hashId(s.src, s.ctx)];
      return text === undefined || (s.src !== "" && check(s.src, text) !== null);
    });
  expect(missing.map((s) => `${s.where} ${s.domain} ${s.src}`)).toEqual([]);
});

test("V0.2's apps at their old addresses are called by their manifests' names, as V0.2 translated them", () => {
  const lost = [...V02_APPS].filter(([name, title]) => catalog[name]?.[hashId(title, "manifest.name")]?.s !== title);
  expect(lost).toEqual([]);
});

test("the count", () => {
  const unique = new Map(all.map((s) => [`${s.domain}\u0004${s.ctx}\u0004${s.src}`, s]));
  const ours = [...unique.values()].filter((s) => s.domain.startsWith("pol-"));
  const translated = ours.filter((s) => english[s.domain]?.[hashId(s.src, s.ctx)] !== undefined);
  console.info(
    `words: ${unique.size} sentences, ${unique.size - ours.length} in V0.2's domains, ${translated.length} of pol's own with English, ${ours.length - translated.length} without`,
  );
  expect(translated.length).toBe(ours.length);
});
