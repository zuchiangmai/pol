// Every sentence a workshop app throws for a person to read has its
// translations (src/said says it in the person's language): it is a sentence
// of the app's own domain, in V0.2's catalogue or in
// packages/ui/src/locale/l10n/added.json, of V0.2's "os", one of V0.2's server
// replies (said/server.js), or one of pol's own (src/said, domain pol-said).
// The sentences are read from the source: the Chinese written in a
// `new Error(…)` or `refusal(…)`, or a constant of the app (`const NAME =
// "…"`, or a field of `const NAME = { … }`) named there.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";
import { shellWords } from "../../../scripts/shell-words.ts";

const root = join(import.meta.dirname, "../../..");
const l10n = join(root, "packages/ui/src/locale/l10n");
const HAN = /[㐀-鿿豈-﫿]/;
const STRING = /"((?:[^"\\]|\\.)*)"/g;

const catalog = JSON.parse(readFileSync(join(l10n, "catalog.json"), "utf8")) as Record<string, Record<string, { s: string }>>;
const added = JSON.parse(readFileSync(join(l10n, "added.json"), "utf8")) as Record<string, { s: string }[]>;
const server = new Set(
  [...readFileSync(join(root, "packages/ui/src/said/server.js"), "utf8").matchAll(/^\s*"([^"]+)": \(\) =>/gm)].map((m) => m[1]),
);
const ours = new Set(shellWords(root, ["packages/ui/src/said"]).map((s) => s.src));
const sources = (domain: string): Set<string> =>
  new Set([...Object.values(catalog[domain] ?? {}).map((x) => x.s), ...(added[domain] ?? []).map((x) => x.s)]);
const os = sources("os");

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(path) ? [path] : [];
  });
const unquote = (s: string): string => JSON.parse(`"${s}"`) as string;

/** The text between the parenthesis at `open` and the one that closes it, strings skipped. */
function inside(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "`" || c === "'") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "(") depth++;
    if (c === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return "";
}

interface Thrown {
  readonly where: string;
  readonly s: string;
}

/** The Chinese sentences an app throws, from its sources. */
function thrownBy(app: string): Thrown[] {
  const paths = files(join(root, "market", app, "src"));
  const texts = new Map(paths.map((p) => [p, readFileSync(p, "utf8")]));
  // The app's constants, and those of the contracts apps import (app-kit views): a sentence, or a map of them.
  const named = new Map<string, string>();
  const shared = files(join(root, "packages/app-kit/src/views")).map((p) => readFileSync(p, "utf8"));
  for (const text of [...shared, ...texts.values()]) {
    for (const m of text.matchAll(/const ([A-Z_]+) =\s*"((?:[^"\\]|\\.)*)"/g)) named.set(m[1] ?? "", unquote(m[2] ?? ""));
    for (const m of text.matchAll(/const ([A-Z_]+)(?::[^=]+)? = \{([^}]*)\}/g)) {
      for (const f of (m[2] ?? "").matchAll(/(\w+): "((?:[^"\\]|\\.)*)"/g)) named.set(`${m[1]}.${f[1]}`, unquote(f[2] ?? ""));
    }
  }
  const out: Thrown[] = [];
  for (const [path, text] of texts) {
    for (const m of text.matchAll(/\b(?:new Error|refusal)\(/g)) {
      const open = (m.index ?? 0) + m[0].length - 1;
      const args = inside(text, open);
      const where = `${relative(root, path)}:${text.slice(0, open).split("\n").length}`;
      for (const x of args.matchAll(STRING)) if (HAN.test(x[1] ?? "")) out.push({ where, s: unquote(x[1] ?? "") });
      for (const x of args.matchAll(/\b[A-Z_]{2,}(?:\.\w+)?\b/g)) {
        const s = named.get(x[0]);
        if (s !== undefined && HAN.test(s)) out.push({ where, s });
      }
    }
  }
  return out;
}

const apps = readdirSync(join(root, "market")).filter((name) => statSync(join(root, "market", name, "src"), { throwIfNoEntry: false }));

test("every sentence a workshop app throws for a person to read has its translations", () => {
  const all = apps.flatMap((app) => thrownBy(app).map((x) => ({ app, ...x })));
  expect(all.length).toBeGreaterThan(80);
  const lost = all.filter(({ app, s }) => !sources(app).has(s) && !os.has(s) && !server.has(s) && !ours.has(s));
  expect(lost.map(({ app, where, s }) => `${where} ${app} ${s}`)).toEqual([]);
});
