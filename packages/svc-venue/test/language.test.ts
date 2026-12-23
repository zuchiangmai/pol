import { expect, test } from "vitest";
import { languageLabel, wrongLanguage } from "../src/language.ts";

test("names a language in full and keeps its code", () => {
  expect(languageLabel("de")).toBe("German (de)");
  expect(languageLabel("zh-Hans")).toBe("Simplified Chinese (zh-Hans)");
});

test("lines vote on a batch, so a quoted name or an all-kanji heading does not condemn it", () => {
  const copied = "穿透深度决定剂量，而不是功率";
  expect(wrongLanguage([copied, copied, "Die Dosis zählt"], "de")).toBe(true);
  expect(wrongLanguage(["Die Dosis zählt", "Das Wort 气 (Qi) heißt Atem", "Ende"], "de")).toBe(false);
  expect(wrongLanguage(["心血管疾患予防運動処方概論", "運動は薬である。", "続けることが大切だ。"], "ja")).toBe(false);
  expect(wrongLanguage([copied, copied], "ja")).toBe(true);
  expect(wrongLanguage(["將紅光劑量"], "zh-Hans")).toBe(true);
  expect(wrongLanguage(["将红光剂量"], "zh-Hans")).toBe(false);
  expect(wrongLanguage(["將紅光劑量"], "zh-Hant")).toBe(false);
  expect(wrongLanguage([], "de")).toBe(false);
});
