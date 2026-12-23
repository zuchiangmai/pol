import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { applyLanguages, appWords } from "@pol/locale/words";
import { expect, test } from "vitest";
import { parseModule } from "../../../scripts/ast.ts";
import { saidIn } from "../../../scripts/words-calls.ts";

interface Entry {
  readonly s: string;
  readonly ctx?: string;
}

const archiveRoot = join(import.meta.dirname, "..");
const l10n = new URL("../../../packages/locale/src/locale/l10n/", import.meta.url);
const read = <T>(file: string): T => JSON.parse(readFileSync(new URL(file, l10n), "utf8")) as T;

function walkFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walkFiles(path) : /\.tsx?$/.test(path) ? [path] : [];
  });
}

function liveArchiveEntries(): Entry[] {
  const seen = new Map<string, Entry>();
  for (const e of Object.values(read<Record<string, Record<string, Entry>>>("catalog.json").archive ?? {})) {
    seen.set(`${e.ctx ?? ""}\u0004${e.s}`, e);
  }
  for (const path of walkFiles(join(archiveRoot, "src"))) {
    const text = readFileSync(path, "utf8");
    const ast = parseModule(text, path);
    for (const call of saidIn(ast, text, "archive")) {
      if (call.src) seen.set(`${call.ctx}\u0004${call.src}`, call.ctx ? { s: call.src, ctx: call.ctx } : { s: call.src });
    }
  }
  return [...seen.values()];
}

const book: readonly Entry[] = liveArchiveEntries();
const hansValues: readonly string[] = Object.values(read<Record<string, string>>("hans/archive.json"));
const enValues: readonly string[] = Object.values(read<Record<string, Record<string, string>>>("packs/en.json").archive ?? {});

const RETIRED: Readonly<Record<string, readonly string[]>> = {
  "zh-Hans": ["讲稿", "演示讲稿", "文字稿", "翻页点", "标定", "合成", "设计助手"],
  en: ["slide deck", "design assistant", "calibrat", "turn point", "synthes", "audio + slides"],
};

test.each(Object.entries(RETIRED))("Archive names slides, transcripts, page turns and AI one way in %s", async (lang, terms) => {
  await applyLanguages([lang]);
  const t = appWords("archive");
  expect(book.length).toBeGreaterThan(300);
  const extra = lang === "zh-Hans" ? hansValues : enValues;
  const said = [...book.map((e) => t(e.s, e.ctx ? { $ctx: e.ctx } : {})), ...extra];
  expect(said.filter((s) => terms.some((w) => s.toLowerCase().includes(w)))).toEqual([]);
});
