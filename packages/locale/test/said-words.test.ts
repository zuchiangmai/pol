import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";
import { shellWords } from "../../../scripts/shell-words.ts";
import { hashId } from "../src/locale/i18n.ts";
import HANS from "../src/locale/l10n/packs/zh-Hans.ts";

const root = join(import.meta.dirname, "../../..");
const l10n = join(root, "packages/locale/src/locale/l10n");
const HAN = /[㐀-鿿豈-﫿]/;
const STRING = /"((?:[^"\\]|\\.)*)"/g;

const catalog = JSON.parse(readFileSync(join(l10n, "catalog.json"), "utf8")) as Record<string, Record<string, { s: string }>>;
const english = JSON.parse(readFileSync(join(l10n, "packs/en.json"), "utf8")) as Record<string, Record<string, string>>;
const ours = new Set(shellWords(root, ["packages/locale/src/said"]).map((s) => s.src));

function hasTranslation(app: string, s: string): boolean {
  if (ours.has(s)) return true;
  const id = hashId(s);
  if (catalog[app]?.[id]?.s === s || catalog.os?.[id]?.s === s) return true;
  if (HAN.test(s)) return english[app]?.[id] !== undefined || english.os?.[id] !== undefined;
  return HANS[app]?.[id] !== undefined || HANS.os?.[id] !== undefined;
}

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(path) ? [path] : [];
  });
const unquote = (s: string): string => JSON.parse(`"${s}"`) as string;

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

const SENTENCE = /^\p{Lu}[^\n]*\s[^\n]*[.?!]$/u;
const forPeople = (s: string): boolean => HAN.test(s) || SENTENCE.test(s);

interface Thrown {
  readonly where: string;
  readonly s: string;
}

function thrownBy(app: string): Thrown[] {
  const paths = files(join(root, "market", app, "src"));
  const texts = new Map(paths.map((p) => [p, readFileSync(p, "utf8")]));
  const named = new Map<string, string>();
  for (const text of texts.values()) {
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
      for (const x of args.matchAll(STRING)) if (forPeople(unquote(x[1] ?? ""))) out.push({ where, s: unquote(x[1] ?? "") });
      for (const x of args.matchAll(/\b[A-Z_]{2,}(?:\.\w+)?\b/g)) {
        const s = named.get(x[0]);
        if (s !== undefined && forPeople(s)) out.push({ where, s });
      }
    }
  }
  return out;
}

const apps = readdirSync(join(root, "market")).filter((name) => statSync(join(root, "market", name, "src"), { throwIfNoEntry: false }));

test("every sentence a workshop app throws for a person to read has its translations", () => {
  const all = apps.flatMap((app) => thrownBy(app).map((x) => ({ app, ...x })));
  expect(all.length).toBeGreaterThan(80);
  const lost = all.filter(({ app, s }) => !hasTranslation(app, s));
  expect(lost.map(({ app, where, s }) => `${where} ${app} ${s}`)).toEqual([]);
});
