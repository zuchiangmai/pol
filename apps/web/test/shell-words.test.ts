// @vitest-environment happy-dom

import { backTitle } from "@pol/ui-layout/back";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { clockOf, lineOf, wordOf } from "../../../packages/client/ui-city/src/status.ts";
import { tileMarks } from "../../../packages/client/ui-kit/src/app-look.ts";
import { bootL10n } from "../../../packages/locale/src/locale/l10n/load.ts";
import { chooseLang } from "../../../packages/locale/src/locale/l10n/pick.ts";
import { applyLanguages } from "../../../packages/locale/src/words.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["en"]));
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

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
  expect(page.textContent).not.toMatch(/\p{Script=Han}/u);

  expect(tileMarks("Curation", undefined, { waiting: 4, label: "", unread: true }).label).toContain("4 waiting");
  expect(tileMarks("Curation", "boom", undefined).note).toBe("Couldn’t run");
  expect(backTitle(null)).toBe("Back to Home");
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
  globalThis.addEventListener("pol:l10n", redraw);

  await applyLanguages(["zh-Hans"]);
  expect(redraw).toHaveBeenCalled();
  expect(document.documentElement.lang).toBe("zh-Hans");
  expect(page.textContent).toContain("返回桌面");
  expect(backTitle(null)).toBe("返回桌面");
  expect(clockOf(new Date(2026, 10, 16, 21, 10).getTime(), new Date(2026, 10, 18, 21, 40).getTime())).toBe("11月16日 21:10");

  await applyLanguages(["ar"]);
  expect(document.documentElement.lang).toBe("ar");
  expect(document.documentElement.dir).toBe("rtl");
  expect(page.textContent).toContain("Home");

  chooseLang("en");
  await vi.waitFor(() => expect(document.documentElement.dir).toBe("ltr"));
  await flush();
  expect(document.documentElement.lang).toBe("en");
  expect(reload).not.toHaveBeenCalled();
  globalThis.removeEventListener("pol:l10n", redraw);
  vi.unstubAllGlobals();
});
