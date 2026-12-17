import { expect, test, vi } from "vitest";
import { CATALOG_TEXT, catalogEntry, catalogFields, catalogMessages, readCatalog } from "../src/catalog.ts";
import { documentExcerpt } from "../src/client/lib/tidy.ts";

const entry = { lang: "en", title: "Sleep", summary: "Sleep and clocks", keywords: ["Clock"] };
const input = { kind: "file", lang: "fr-CA", title: "slides", text: "睡眠\nTiming" } as const;

test("a bounded sample spans the deck, excludes speaker notes, skips empty and broken pages, and never splits a pair", async () => {
  const text = vi.fn(async (i: number, notes?: boolean) => {
    if (i === 0) return `Cover ${"a".repeat(593)}🎶`;
    if (i === 1) throw new Error("unreadable");
    if (i === 2) return " ";
    return `Page ${i} ${notes === false ? "!" : "private"}${"0".repeat(1300)}`;
  });
  const sample = await documentExcerpt({ count: 32, text });
  expect(sample).toContain("Cover");
  expect(sample).toContain("Page 31 !");
  expect(sample).not.toContain("private");
  expect(sample).not.toMatch(/[\uD800-\uDFFF]/u);
  expect(sample.length).toBeLessThanOrEqual(CATALOG_TEXT);
  text.mockClear();
  expect(await documentExcerpt({ count: 2000, text })).toContain("Page 1999 !");
  expect(text).toHaveBeenCalledTimes(32);
  expect(await documentExcerpt({ count: 1, text: async () => "" })).toBe("");
});

test("catalog languages follow the viewer with an English fallback while all entries remain discoverable", () => {
  const other = { ...entry, lang: "zh", title: "睡眠", summary: "睡眠与生物钟", keywords: ["生物钟"] };
  const catalog = readCatalog({ title: "睡眠", entries: [entry, other, { ...entry, lang: "fr" }] }, input);
  expect(catalog?.title).toBe("睡眠");
  expect(catalogEntry(catalog, "zh-CN")?.summary).toBe("睡眠与生物钟");
  expect(catalogEntry(catalog, "zh-Hant")?.lang).toBe("zh-Hans");
  expect(catalogEntry(catalog, "fr-CA")?.lang).toBe("fr");
  expect(catalogEntry(catalog, "de")?.lang).toBe("en");
  expect(catalogFields(catalog)).toContain("Clock");
  expect(catalogFields(catalog)).toContain("生物钟");
  expect(JSON.parse(catalogMessages(input)[1]?.content ?? "{}").languages).toEqual(["zh-Hans", "en", "fr"]);
});

test("the source must support a title, malformed or duplicated rows and excessive keywords are not kept", () => {
  const catalog = readCatalog(
    {
      title: "Invented title",
      entries: [
        null,
        { ...entry, lang: "xx??" },
        { ...entry, summary: "<b>hi</b>" },
        { ...entry, summary: "x".repeat(401) },
        { ...entry, keywords: ["Clock", "clock", "", "<bad>", "  time  ", null, "x".repeat(99)] },
        entry,
      ],
    },
    input,
  );
  expect(catalog).toEqual({ entries: [{ ...entry, keywords: ["Clock", "time"] }] });
  expect(readCatalog({ entries: [null, { lang: "en" }] }, input)).toBeUndefined();
});

test("credits require complete literal bylines and never create identities from model output", async () => {
  const text = await documentExcerpt({
    count: 1,
    text: async () => "Open Studio\n作者：青苔\nTranslated by Pine Studio\n正文\n## References\nBy Elm",
  });
  const row = { name: "青苔", role: "作者", evidence: "作者：青苔", did: "did:web:example.org" };
  const byline = [
    { name: "Pine Studio", role: "Translated by", evidence: "Translated by Pine Studio" },
    row,
    row,
    { name: "Elm", role: "By", evidence: "By Elm" },
    { name: "青苔", role: "编辑", evidence: "作者：青苔" },
    { name: "Pine", role: "Translated by", evidence: "Translated by Pine" },
  ];
  expect(readCatalog({ byline }, { ...input, text })).toEqual({
    entries: [],
    byline: [
      { name: "青苔", roleName: "撰文" },
      { name: "Pine Studio", roleName: "Translation" },
    ],
  });
  expect(readCatalog({ byline }, { ...input, text, languages: ["en"] })).toBeUndefined();
});

test.each([
  ["Uploaded by Pine", "by", "Pine", "by Pine"],
  ["Presented By Pine", "By", "Pine", "By Pine"],
  ["Example: By Pine", "By", "Pine", "By Pine"],
  ["作者：青苔", "编辑", "青苔", "编辑：青苔"],
  ["参考文献\n作者：青苔", "作者", "青苔", "作者：青苔"],
  ["作者：青苔工作室", "作者", "青苔", "作者：青苔"],
  ["By did:web:example.org", "By", "did:web:example.org", "By did:web:example.org"],
  ["摄影：青苔", "摄影", "青苔", "摄影：青苔"],
  ["By unknown", "By", "unknown", "By unknown"],
  ["By Pine did the work", "By", "Pine", "By Pine"],
  ["文字".repeat(CATALOG_TEXT) + "\nBy Pine", "By", "Pine", "By Pine"],
] as const)("unverified attribution %# does not suppress keywords", (text, role, name, evidence) => {
  const catalog = readCatalog({ byline: [{ name, role, evidence }], entries: [entry] }, { ...input, text });
  expect(catalog).toEqual({ entries: [entry] });
});
