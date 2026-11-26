// The home page's title (zumind 0180): the city's name, then its tagline, as the tab's other titles are written.

import { expect, test } from "vitest";
import { documentTitle, homeTitle } from "../src/routes.ts";

test("the home page's title is the name, then the tagline; with none, the name alone", () => {
  expect(homeTitle("ZuChiangMai", "A lasting Zuzalu hub in Chiang Mai")).toBe("ZuChiangMai · A lasting Zuzalu hub in Chiang Mai");
  expect(homeTitle("ZuChiangMai", "  x  ")).toBe("ZuChiangMai · x");
  for (const none of [undefined, "", "   "]) expect(homeTitle("ZuChiangMai", none)).toBe("ZuChiangMai");
  // The same separator as a page's title beside the city's.
  expect(homeTitle("A", "B").split(" · ")).toEqual(documentTitle("B", "A").split(" · ").reverse());
});
