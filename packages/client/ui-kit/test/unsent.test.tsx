// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test } from "vitest";
import { Unsent } from "../src/unsent.tsx";

afterEach(async () => {
  await applyLanguages(["zh-Hans"]);
});

test("Unsent renders localized labels in English and Simplified Chinese", async () => {
  await applyLanguages(["en"]);
  const enHtml = renderToStaticMarkup(<Unsent pending={true} />);
  expect(enHtml).toContain("Not sent");
  expect(enHtml).toContain("Sending…");
  expect(enHtml).not.toMatch(/[㐀-鿿豈-﫿]/);

  await applyLanguages(["zh-Hans"]);
  const zhHtml = renderToStaticMarkup(<Unsent pending={true} />);
  expect(zhHtml).toContain("未发送");
  expect(zhHtml).toContain("正在发送");
});
