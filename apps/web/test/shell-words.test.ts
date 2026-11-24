// @vitest-environment happy-dom
// The shell in the person's language (@pol/ui/words): the desktop's pieces
// (a tile's marks, the bar's way back, the city's word and time) come out in
// English for a person who reads English, and in the source Chinese for one
// who reads Simplified Chinese. Picking a language applies it with no reload:
// the packs are loaded, `<html lang dir>` follows, and the page is drawn again
// in the new words. The identity pages are drawn in English in their own
// package's test (packages/client/ui-identity test/words.test.tsx).
//
// The language is pinned as packages/ui/test/ui.test.tsx pins it, before the
// modules that read it are loaded: here English first.

import { backTitle } from "@pol/ui-layout/back";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { clockOf, lineOf, wordOf } from "../../../packages/client/ui-city/src/status.ts";
import { tileMarks } from "../../../packages/client/ui-desk/src/tiles.ts";
import { bootL10n } from "../../../packages/locale/src/locale/l10n/load.js";
// @ts-expect-error V0.2's language menu is plain JavaScript with no types; it is carried as it was (zumind 0144).
import { chooseLang } from "../../../packages/locale/src/locale/l10n/pick.js";
import { applyLanguages } from "../../../packages/locale/src/words.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What the bar and a tile put on the page, drawn as the shell draws them: afresh. */
function draw(): HTMLElement {
  const page = document.createElement("main");
  const back = document.createElement("button");
  back.textContent = backTitle(null);
  const tile = document.createElement("p");
  tile.textContent = tileMarks("Curation", undefined, { waiting: 4, label: "", unread: true }).label ?? "";
  page.append(back, tile);
  return page;
}

beforeAll(async () => {
  await bootL10n();
});

afterEach(() => {
  document.body.replaceChildren();
});

test("a person who reads English gets the desktop in English", () => {
  const page = draw();
  // Not one Han character is left in what the pages say.
  expect(page.textContent).not.toMatch(/\p{Script=Han}/u);

  expect(tileMarks("Curation", undefined, { waiting: 4, label: "", unread: true }).label).toContain("4 waiting");
  expect(tileMarks("Curation", "boom", undefined).note).toBe("Error");
  expect(backTitle(null)).toBe("Back to home");
  expect(wordOf({ link: "down", pending: 0 }, false)?.text).toBe("Offline");
  const now = new Date(2026, 10, 18, 21, 40).getTime();
  expect(clockOf(new Date(2026, 10, 18, 21, 24).getTime(), now)).toBe("Today 9:24 PM");
  expect(clockOf(new Date(2026, 10, 16, 21, 10).getTime(), now)).toBe("Nov 16, 9:10 PM");
  expect(lineOf({ link: "down", syncedAt: new Date(2026, 10, 17, 9, 5).getTime(), first: undefined }, now)?.text).toBe(
    "Updated Yesterday 9:05 AM",
  );
  expect(document.documentElement.lang).toBe("en");
  expect(document.documentElement.dir).toBe("ltr");
});

test("picking a language draws the page again in it, with no reload, and <html lang dir> follows", async () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...globalThis.location, reload });
  let page = draw();
  document.body.replaceChildren(page);
  const redraw = vi.fn(() => {
    page = draw();
    document.body.replaceChildren(page);
  });
  // Drawn again when the words change, as the locale row hears it (packages/ui locale.ts: V0.2's sibian:l10n).
  globalThis.addEventListener("sibian:l10n", redraw);

  // Simplified Chinese: the source words.
  await applyLanguages(["zh-Hans"]);
  expect(redraw).toHaveBeenCalled();
  expect(document.documentElement.lang).toBe("zh-Hans");
  expect(page.textContent).toContain("返回桌面");
  expect(backTitle(null)).toBe("返回桌面");
  expect(clockOf(new Date(2026, 10, 16, 21, 10).getTime(), new Date(2026, 10, 18, 21, 40).getTime())).toBe("11月16日 21:10");

  // A language written right to left: the page turns, and the words fall back to English, which this build has.
  await applyLanguages(["ar"]);
  expect(document.documentElement.lang).toBe("ar");
  expect(document.documentElement.dir).toBe("rtl");
  expect(page.textContent).toContain("Back to home");

  // 设置 → 语言 picks through V0.2's language menu, which no longer reloads the page.
  chooseLang("en");
  await vi.waitFor(() => expect(document.documentElement.dir).toBe("ltr"));
  await flush();
  expect(document.documentElement.lang).toBe("en");
  expect(reload).not.toHaveBeenCalled();
  globalThis.removeEventListener("sibian:l10n", redraw);
  vi.unstubAllGlobals();
});
