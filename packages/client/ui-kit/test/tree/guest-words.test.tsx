// @vitest-environment happy-dom

import { v } from "@pol/contract/view";
import { applyLanguages } from "@pol/locale/words";
import { afterEach, expect, test } from "vitest";
import { react } from "./renderers.tsx";

afterEach(async () => {
  document.body.replaceChildren();
  await applyLanguages(["zh-Hans"]);
});

const sentFrom = (off: string, on: string) =>
  v("span", { class: "unsent" }, v("span", { class: "off" }, off), v("span", { class: "on" }, on));

test("an app built before pol spoke English still has its unsent mark and service note said in the person's words", async () => {
  await applyLanguages(["en"]);
  const page = await react.open(() => [sentFrom("未发送", "正在发送"), v("p", { class: "k-note warn" }, "需要本城提供「文件」服务。")]);
  expect(page.box.querySelector(".off")?.textContent).toBe("Not sent");
  expect(page.box.querySelector(".on")?.textContent).toBe("Sending…");
  expect(page.box.querySelector(".k-note")?.textContent).toBe("Requires the “Files” service from this city.");
  page.close();
});

test("an app that says its unsent mark in English has it said in the person's words too", async () => {
  await applyLanguages(["zh-Hans"]);
  const page = await react.open(() => sentFrom("Not sent", "Sending…"));
  expect(page.box.querySelector(".off")?.textContent).toBe("未发送");
  expect(page.box.querySelector(".on")?.textContent).toBe("正在发送");
  page.close();
});

test("an app that says its back title and service note in English has them said in the person's words too", async () => {
  await applyLanguages(["zh-Hans"]);
  const page = await react.open(() => [
    v("button", { class: "k-back", title: "Back" }),
    v("p", { class: "k-note warn" }, "Requires the “Files” service from this city."),
  ]);
  expect(page.box.querySelector(".k-back")?.getAttribute("title")).toBe("返回");
  expect(page.box.querySelector(".k-note")?.textContent).toMatch(/^需要本城提供「.+」服务。$/);
  page.close();
});
