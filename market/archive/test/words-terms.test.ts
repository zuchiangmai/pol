import { readFileSync } from "node:fs";
import { applyLanguages, appWords } from "@pol/locale/words";
import { expect, test } from "vitest";

interface Entry {
  readonly s: string;
  readonly ctx?: string;
}

const l10n = new URL("../../../packages/locale/src/locale/l10n/", import.meta.url);
const read = <T>(file: string): T => JSON.parse(readFileSync(new URL(file, l10n), "utf8")) as T;
const book: readonly Entry[] = [
  ...Object.values(read<Record<string, Record<string, Entry>>>("catalog.json").archive ?? {}),
  ...(read<Record<string, readonly Entry[]>>("added.json").archive ?? []),
];

const RETIRED: Readonly<Record<string, readonly string[]>> = {
  "zh-Hans": ["讲稿", "演示讲稿", "文字稿", "翻页点", "标定", "合成", "设计助手"],
  en: ["slide deck", "design assistant", "calibrat", "turn point", "synthes", "audio + slides"],
};

test.each(Object.entries(RETIRED))("Archive names slides, transcripts, page turns and AI one way in %s", async (lang, terms) => {
  await applyLanguages([lang]);
  const t = appWords("archive");
  expect(book.length).toBeGreaterThan(300);
  const said = book.map((e) => t(e.s, e.ctx ? { $ctx: e.ctx } : {}));
  expect(said.filter((s) => terms.some((w) => s.toLowerCase().includes(w)))).toEqual([]);
});
