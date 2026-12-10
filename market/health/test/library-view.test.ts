import { describe, expect, it } from "vitest";
import { type Catalog, parseCatalog } from "../src/client/lib/health/packs.ts";
import {
  chapterTree,
  families,
  familyBytes,
  familyOf,
  familyPack,
  familyStatus,
  packLink,
  packOfHash,
  recommended,
  staleDays,
  statusOf,
  topicNames,
  uiLangOf,
} from "../src/client/library/library-view.ts";

const H = (c: string) => c.repeat(64);
const DAY = 86_400_000;
const topic = (id: string, chapter: string | null, metrics: string[] = []) => ({
  id,
  title: `${id} title`,
  chapter,
  metrics,
  bytes: 2048,
  ...(chapter ? { icd11: { code: "FA25", uri: "http://id.who.int/icd/release/11/mms/1", who: { en: "Gout WHO", zh: "WHO zh" } } } : {}),
});
const pack = (id: string, lang: "en" | "zh-Hans", topics: unknown[]) => ({
  id,
  kind: id.startsWith("public.") ? "public" : "expert",
  access: "public",
  status: "active",
  title: id,
  publisher: { name: "Team", role: "team" },
  reviewed: true,
  lang,
  license: "CC-BY-4.0",
  version: 3,
  manifest: { sha256: H("a"), bytes: 10 },
  bundle: { sha256: H("b"), bytes: 5_000_000 },
  topics,
});

const CAT: Catalog = (() => {
  const r = parseCatalog(
    JSON.stringify({
      format: 1,
      loinc: { version: "2.83", terms: { "14933-6": { name: "Urate [Moles/volume] in Serum or Plasma", status: "ACTIVE" } } },
      topicNames: { gout: { en: "Gout", "zh-Hans": "\u75db\u98ce" }, asthma: { en: "Asthma", "zh-Hans": "\u54ee\u5598" } },
      chapters: [
        { id: "15", uri: "http://id.who.int/icd/release/11/mms/15", who: { en: "Musculoskeletal", zh: "\u808c\u8089\u9aa8\u9abc" } },
        { id: "12", uri: "http://id.who.int/icd/release/11/mms/12", who: { en: "Respiratory", zh: "\u547c\u5438" } },
      ],
      packs: [
        pack("public.en", "en", [topic("gout", "15", ["14933-6"]), topic("asthma", "12"), topic("misc", null)]),
        pack("public.zh-hans", "zh-Hans", [topic("gout", "15", ["14933-6"])]),
      ],
    }),
  );
  if (!r.ok) throw new Error(r.why);
  return r.value;
})();

describe("library page logic", () => {
  it("reads the interface language and recommends the matching public library", () => {
    expect(["en", "zh-Hans", "zh-CN", "zh-Hant", "zh-Hant-HK", "zh-TW", "fr"].map(uiLangOf)).toEqual([
      "en",
      "zh-Hans",
      "zh-Hans",
      "zh-Hant",
      "zh-Hant",
      "zh-Hant",
      "en",
    ]);
    expect(recommended(CAT, "zh-Hant")?.id).toBe("public.zh-hans");
    expect(recommended(CAT, "en")?.id).toBe("public.en");
  });

  it("accepts a library link only from the official or current site and with a valid id", () => {
    const here = "https://polis.exe.xyz/health/d/";
    expect(packLink("https://zuchiangmai.com/health/lib#p=public.en", here)).toBe("public.en");
    expect(packLink("https://www.zuchiangmai.com/health/lib#p=public.en", here)).toBe("public.en");
    expect(packLink("https://zuchiangmai.com.evil.example/health/lib#p=public.en", here)).toBeNull();
    expect(packLink(" https://polis.exe.xyz/health/lib/#p=expert.a.diet ", here)).toBe("expert.a.diet");
    expect(packLink("https://evil.example/health/lib#p=public.en", here)).toBeNull();
    expect(packLink("https://zuchiangmai.com/health/other#p=public.en", here)).toBeNull();
    expect(packLink("https://zuchiangmai.com/health/lib#p=Bad..Id", here)).toBeNull();
    expect(packLink("not a link", here)).toBeNull();
    expect(packOfHash("#p=public.en&c=later")).toBe("public.en");
    expect(packOfHash("")).toBeNull();
  });

  it("groups diseases by WHO chapter in the interface language, sorted, with the rest under Other", () => {
    const p = CAT.packs[0];
    if (!p) throw new Error("pack");
    const zh = chapterTree(CAT, p, "zh-Hant");
    expect(zh.map((g) => [g.id, g.title, g.topics.map((x) => x.name)])).toEqual([
      ["12", "\u547c\u5438", ["\u54ee\u5598"]],
      ["15", "\u808c\u8089\u9aa8\u9abc", ["\u75db\u98ce"]],
      [null, null, ["misc title"]],
    ]);
    expect(chapterTree(CAT, p, "en")[1]?.topics[0]).toEqual({ id: "gout", name: "Gout" });
  });

  it("treats every language of a library as one: its diseases once each, its size summed, its state across all", () => {
    const [fam] = families(CAT.packs, "zh-Hans");
    if (!fam) throw new Error("family");
    expect(familyOf(families(CAT.packs, "en"), "public.zh-hans")?.main.id).toBe("public.en");
    expect(familyPack(fam).topics.map((x) => x.id)).toEqual(["gout", "asthma", "misc"]);
    expect(familyBytes(fam)).toBe(10_000_000);
    const held = (id: string) => ({
      id,
      kind: "public" as const,
      version: 3,
      state: "active" as const,
      missing: null,
      manifest: "",
      updated: 5,
      docs: 2,
      bytes: 9,
    });
    const both = [held("public.en"), held("public.zh-hans")];
    const all = [
      { pack: "public.en", picked: "all" as const },
      { pack: "public.zh-hans", picked: "all" as const },
    ];
    expect(familyStatus(fam, [], [])).toEqual({ s: "off" });
    expect(familyStatus(fam, [], all)).toEqual({ s: "installing" });
    expect(familyStatus(fam, [], all, ["public.en"])).toEqual({ s: "failed" });
    expect(familyStatus(fam, both, all)).toEqual({ s: "on" });
    expect(familyStatus(fam, [held("public.zh-hans")], [all[1] as (typeof all)[number]])).toEqual({ s: "partial" });
    expect(familyStatus(fam, both, [all[0] as (typeof all)[number], { pack: "public.zh-hans", picked: ["gout"] }])).toEqual({
      s: "partial",
    });
    const gone = { ...held("public.zh-hans"), state: "withdrawn" as const };
    expect(familyStatus(fam, [gone], [all[1] as (typeof all)[number]])).toEqual({ s: "partial" });
    const withdrawn = families(
      CAT.packs.map((p) => (p.id === "public.zh-hans" ? { ...p, status: "withdrawn" as const } : p)),
      "zh-Hans",
    );
    expect(withdrawn[0]?.main.id).toBe("public.en");
  });

  it("tells a library's state from what is installed and subscribed, and when the catalog is old", () => {
    const h = {
      id: "public.en",
      kind: "public" as const,
      version: 3,
      state: "active" as const,
      missing: null,
      manifest: "",
      updated: 5,
      docs: 2,
      bytes: 9,
    };
    expect(statusOf("public.en", [], [])).toEqual({ s: "off" });
    expect(statusOf("public.en", [], [{ pack: "public.en", picked: "all" }])).toEqual({ s: "installing" });
    expect(statusOf("public.en", [], [{ pack: "public.en", picked: "all" }], ["public.en"])).toEqual({ s: "failed" });
    expect(statusOf("public.en", [], [{ pack: "public.en", picked: "all" }], ["public.zh-hans"])).toEqual({ s: "installing" });
    expect(statusOf("public.en", [h], [{ pack: "public.en", picked: ["gout"] }])).toEqual({ s: "on", picked: ["gout"] });
    expect(statusOf("public.en", [{ ...h, state: "withdrawn" }], [{ pack: "public.en", picked: "all" }])).toEqual({ s: "withdrawn" });
    expect(staleDays(null, 10 * DAY)).toBeNull();
    expect(staleDays(9 * DAY, 10 * DAY)).toBeNull();
    expect(staleDays(6 * DAY, 10 * DAY)).toBe(4);
  });

  it("shows each library once, in the interface language, with its other language versions under it", () => {
    const expert = CAT.packs.map((p) => ({ ...p, id: "expert.lee", kind: "expert" as const }))[0];
    if (!expert) throw new Error("no pack");
    const shape = (ui: "en" | "zh-Hans" | "zh-Hant") =>
      families([...CAT.packs, expert], ui).map((f) => [f.main.id, f.others.map((o) => o.id)]);
    expect(shape("zh-Hans")).toEqual([
      ["public.zh-hans", ["public.en"]],
      ["expert.lee", []],
    ]);
    expect(shape("zh-Hant")[0]).toEqual(["public.zh-hans", ["public.en"]]);
    expect(shape("en")[0]).toEqual(["public.en", ["public.zh-hans"]]);
    const onlyEn = CAT.packs.filter((p) => p.lang === "en");
    expect(families(onlyEn, "zh-Hans").map((f) => [f.main.id, f.others.length])).toEqual([["public.en", 0]]);
  });

  it("names a library's diseases in the interface language", () => {
    const en = CAT.packs.find((p) => p.id === "public.en");
    if (!en) throw new Error("no pack");
    expect(topicNames(CAT, en, "en")).toEqual(["Gout", "Asthma", "misc title"]);
    expect(topicNames(CAT, en, "zh-Hans")).toEqual(["\u75db\u98ce", "\u54ee\u5598", "misc title"]);
  });
});
