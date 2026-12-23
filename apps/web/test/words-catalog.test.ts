import { readFileSync } from "node:fs";
import { join } from "node:path";
import { V02_APPS } from "@pol/ui-layout/addresses";
import { expect, test } from "vitest";
import { check, hashId } from "../../../packages/locale/src/locale/i18n.ts";
import type { Pack } from "../../../packages/locale/src/locale/l10n/load.ts";
import hans from "../../../packages/locale/src/locale/l10n/packs/zh-Hans.ts";
import { shellWords } from "../../../scripts/shell-words.ts";

const root = new URL("../../..", import.meta.url).pathname;
const l10n = join(root, "packages/locale/src/locale/l10n");
type Catalog = Record<string, Record<string, { s: string; ctx?: string }>>;
const catalog = JSON.parse(readFileSync(join(l10n, "catalog.json"), "utf8")) as Catalog;
const english = JSON.parse(readFileSync(join(l10n, "packs/en.json"), "utf8")) as Pack;
const otherOf = (src: string): Pack => (/[\u3400-\u9fff]/.test(src) ? english : hans);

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

test("every sentence of pol's own has its other language, with the same placeholders: English for a Chinese source, Simplified Chinese for an English one", () => {
  const missing = all
    .filter((s) => s.domain.startsWith("pol-"))
    .filter((s) => {
      const text = otherOf(s.src)[s.domain]?.[hashId(s.src, s.ctx)];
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
  const translated = ours.filter((s) => otherOf(s.src)[s.domain]?.[hashId(s.src, s.ctx)] !== undefined);
  console.info(
    `words: ${unique.size} sentences, ${unique.size - ours.length} in V0.2's domains, ${translated.length} of pol's own in both languages, ${ours.length - translated.length} without`,
  );
  expect(translated.length).toBe(ours.length);
});
