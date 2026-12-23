import { expect, test } from "vitest";
import { hashId } from "../../../packages/locale/src/locale/i18n.ts";
import { builtinPack } from "../../../packages/locale/src/locale/l10n/load.ts";
import { buildHantPacks } from "../../../scripts/hant-words.ts";
import { shellWords } from "../../../scripts/shell-words.ts";

const root = new URL("../../..", import.meta.url).pathname;

test("the Traditional Chinese packs hold every sentence of pol's own, generated deterministically at load time", async () => {
  const expected = await buildHantPacks(root);
  const hant = await builtinPack("zh-Hant");
  const hantHk = await builtinPack("zh-Hant-HK");
  expect(hant).toEqual(expected["zh-Hant"]);
  expect(hantHk).toEqual(expected["zh-Hant-HK"]);
  const missing = shellWords(root)
    .filter((s) => s.domain.startsWith("pol-") && s.src !== "" && /[a-zA-Z\u3400-\u9fff]/.test(s.src.replace(/\{\w+\}/g, "")))
    .filter((s) => hant?.[s.domain]?.[hashId(s.src, s.ctx)] === undefined);
  expect(missing.map((s) => `${s.where} ${s.domain} ${s.src}`)).toEqual([]);
});
