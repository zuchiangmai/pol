import { afterEach, expect, test } from "vitest";
import { applyLanguages, appWords, domain } from "../src/words.ts";

afterEach(async () => {
  await applyLanguages(["zh-Hans"]);
});

test("an app's words are its own domain's, then os's for what it does not say itself", async () => {
  await applyLanguages(["zh-Hans"]);
  const t = appWords("local");
  expect(domain("local")("Back to Home")).toBe("Back to Home");
  expect(t("Back to Home")).toBe(domain("os")("Back to Home"));
  expect(t("Back to Home")).not.toBe("Back to Home");
  expect(t.domain).toBe("local");
});

test("what the app says itself wins over os, and what nobody says stays as it is", async () => {
  await applyLanguages(["zh-Hans"]);
  const t = appWords("zutalk");
  expect(t("Live captions")).toBe(domain("zutalk")("Live captions"));
  expect(t("Nobody says this {n}", { n: 2 })).toBe("Nobody says this 2");
});
