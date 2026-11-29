import { beforeAll, expect, test } from "vitest";
import { applyLanguages, domain } from "../src/words.ts";

beforeAll(async () => {
  await applyLanguages(["en"]);
});

test("Garden's sheet after publishing and its card's fields have English words", () => {
  const t = domain("garden");
  expect([t("已发布"), t("名片"), t("名字"), t("简介")]).toEqual(["Published", "Card", "Name", "Bio"]);
});

test("Post counts an English post against X's 280, not the 140 Chinese characters", () => {
  expect(domain("post")("{n}/140 字", { n: 68, weight: 136 })).toBe("136/280 characters");
  expect(domain("post")("第 {n} 段超出 X 字数上限（{used}/140 字）", { n: 2, used: 150, weight: 300 })).toBe(
    "Post 2 is over X’s character limit (300/280).",
  );
});

test("the new-event form names its Visibility control by the words it shows", () => {
  expect(domain("events")("谁能看到")).toBe("Visibility");
  expect(domain("events")("发起人")).toBe("Hosts");
  expect(domain("events")("添加发起人")).toBe("Add Host");
  expect(domain("events")("设置")).toBe("Settings");
  expect(domain("events")("{name} 发起", { name: "Ada" })).toBe("Hosted by Ada");
  expect(domain("curate")("添加发起人")).toBe("Add Host");
});

test("Live sealing sheet and Archive report view resolve English translations", () => {
  const tl = domain("live");
  const ta = domain("archive");
  expect([tl("现场讨论"), tl("更新报告"), tl("自动拟一句")]).toEqual(["Live Discussion", "Update Report", "Draft Summary"]);
  expect([ta("现场"), ta("{people} 人参与 · {says} 条想法", { people: 12, says: 5 }), ta("其余 {n} 条想法", { n: 3 })]).toEqual([
    "Live",
    "12 participated · 5 thoughts",
    "3 more thoughts",
  ]);
});
