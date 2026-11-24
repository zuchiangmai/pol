// The shell's words against V0.2's catalogue (packages/ui words.ts): a
// sentence said in one of V0.2's domains must be in V0.2's catalogue under
// that domain, with the same context, or its translations are silently lost;
// a sentence of pol's own lives in a domain named pol-… and has its English in
// the built-in pack. The sentences are read from the source by
// scripts/shell-words.ts, which also names the folders that are read.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { V02_APPS } from "@pol/ui-layout/addresses";
import { expect, test } from "vitest";
import { check, hashId } from "../../../packages/locale/src/locale/i18n.js";
import { shellWords } from "../../../scripts/shell-words.ts";

const root = new URL("../../..", import.meta.url).pathname;
const l10n = join(root, "packages/locale/src/locale/l10n");
type Catalog = Record<string, Record<string, { s: string; ctx?: string }>>;
const catalog = JSON.parse(readFileSync(join(l10n, "catalog.json"), "utf8")) as Catalog;
const english = JSON.parse(readFileSync(join(l10n, "packs/en.json"), "utf8")) as Record<string, Record<string, string>>;

const all = shellWords(root);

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
