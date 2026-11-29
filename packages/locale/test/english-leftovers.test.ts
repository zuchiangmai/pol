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
