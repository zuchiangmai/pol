import { expect, test } from "vitest";
import { SAME_LANGUAGE, stillTranslates, textMark, translationLang } from "../src/kinds/tape.ts";

test("textMark gives V0.2's fingerprint: FNV-1a 32-bit over UTF-16 code units, 8 lower-case hex digits", () => {
  expect(textMark("")).toBe("811c9dc5");
  expect(textMark("大家好")).toBe("168b15d7");
  expect(textMark("Prediction markets are epistemic engines.")).toBe("940317fd");
  expect(textMark("a😀")).toBe("1c8ecbf9");
});

test("a translation still translates its sentence when it kept nothing, the sentence, or the sentence's V0.2 fingerprint", () => {
  expect(stillTranslates(undefined, "大家好")).toBe(true);
  expect(stillTranslates("", "大家好")).toBe(true);
  expect(stillTranslates("大家好", "大家好")).toBe(true);
  expect(stillTranslates(textMark("大家好"), "大家好")).toBe(true);
  expect(stillTranslates("大家早", "大家好")).toBe(false);
  expect(stillTranslates(textMark("大家早"), "大家好")).toBe(false);
});

test("V0.2's zh is the Simplified Chinese V0.3 calls zh-Hans; every other code stays as it is", () => {
  expect(SAME_LANGUAGE).toEqual({ zh: "zh-Hans" });
  expect(translationLang("zh")).toBe("zh-Hans");
  expect(translationLang("zh-Hans")).toBe("zh-Hans");
  expect(translationLang("zh-Hant")).toBe("zh-Hant");
  expect(translationLang("en")).toBe("en");
});
