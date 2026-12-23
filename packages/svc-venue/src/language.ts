import { toSimplifiedChinese } from "./hant.ts";

const HAN = /\p{Script=Han}/gu;
const LETTERS = /\p{L}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

export function languageLabel(lang: string): string {
  const name = new Intl.DisplayNames(["en"], { type: "language" }).of(lang);
  return name && name !== lang ? `${name} (${lang})` : lang;
}

export function isStrayLine(text: string, lang: string): boolean {
  const han = count(text, HAN);
  if (lang === "zh-Hans") return toSimplifiedChinese(text) !== text;
  if (lang.startsWith("zh")) return false;
  if (lang === "ja") return han >= 10 && !KANA.test(text);
  return han >= 4 && han > count(text, LETTERS) * 0.3;
}

export function wrongLanguage(texts: readonly string[], lang: string): boolean {
  const stray = texts.filter((text) => isStrayLine(text, lang)).length;
  return stray > 0 && stray * 2 >= texts.length;
}
