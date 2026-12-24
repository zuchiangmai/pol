import { afterEach, expect, test } from "vitest";
import { hashId, use } from "../src/locale/i18n.ts";
import { sentence } from "../src/said/index.ts";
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

test("on a device that reads the source's language, the source is the words: os's own wording of it does not replace it", async () => {
  await applyLanguages(["en"]);
  const src = "Couldn’t connect to this city.";
  const os = new Map([[hashId(src, ""), { text: "Cannot reach this city.", loc: "en", tier: 4, stale: false }]]);
  use(new Map([["os", os]]), { save: false });
  expect(appWords("pol-hall")(src)).toBe(src);
  expect(sentence("pol-hall", src)).toBe(src);
  expect(appWords("os")(src)).toBe("Cannot reach this city.");
});

test.each([
  ["zh-Hans", "回顾稿", "导入"],
  ["zh-Hant", "回顧稿", "導入"],
  ["zh-Hant-HK", "回顧稿", "導入"],
])("uses the same Recap and Replay names across %s apps", async (locale, recap, importVerb) => {
  await applyLanguages([locale]);
  for (const app of ["archive", "plaza", "garden", "post", "demos", "podcast"]) {
    const t = appWords(app);
    expect(t("Recap")).toBe(recap);
    expect(t("Replay")).toBe("回放");
  }
  const post = appWords("post");
  expect(post("Import Recap")).toBe(importVerb + recap);
  expect(post("Recaps")).toBe(recap);
  expect(post("Replays")).toBe("回放");
  const demos = appWords("demos");
  expect(demos("Generate Recap")).toBe(`生成${recap}`);
  expect(demos("Create Replay")).toContain("回放");
  expect(demos("Prepare Recap")).toContain(recap);
  expect(demos("Check the Recap, slide numbers and recording times.")).toContain(recap);
});
