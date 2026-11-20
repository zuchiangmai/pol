// @vitest-environment happy-dom
// The shell in the person's language (@pol/ui/words): the desktop's pieces
// (the card that asks for the recovery key, a tile's marks, the bar's way
// back, the city's word and time)
// and the identity pages (the recovery-key sign-in, handing an identity over,
// the name line) come out in English for a person who reads English, and in
// the source Chinese for one who reads Simplified Chinese. Picking a language
// applies it with no reload: the packs are loaded, `<html lang dir>` follows,
// and the page is drawn again in the new words.
//
// The language is pinned as packages/ui/test/ui.test.tsx pins it, before the
// modules that read it are loaded: here English first.

import { backTitle } from "@pol/ui-layout/back";
import { randomRotationSecret } from "@pol/zu";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { clockOf, lineOf, wordOf } from "../../../packages/client/ui-city/src/status.ts";
import { tileMarks } from "../../../packages/client/ui-desk/src/tiles.ts";
import { givePanel } from "../../../packages/client/ui-identity/src/link-pages.ts";
import { nameLine } from "../../../packages/client/ui-identity/src/me-name.ts";
import { recoverForm } from "../../../packages/client/ui-identity/src/recover-page.ts";
import { saveCard } from "../../../packages/client/ui-identity/src/save-card.ts";
import { bootL10n } from "../../../packages/ui/src/v02/l10n/load.js";
// @ts-expect-error V0.2's language menu is plain JavaScript with no types; it is carried as it was (zumind 0144).
import { chooseLang } from "../../../packages/ui/src/v02/l10n/pick.js";
import { applyLanguages, onWords } from "../../../packages/ui/src/words.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const rotation = { curve: "p256" as const, secret: randomRotationSecret("p256") };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What the desktop and the identity pages put on the page, drawn as the shell draws them: afresh. */
function draw(): HTMLElement {
  const page = document.createElement("main");
  page.append(
    saveCard({ did: "did:zu:x", rotation }, async () => {}) as HTMLElement,
    recoverForm({
      log: async () => [],
      submit: async () => {},
      resolveName: async () => undefined,
      keep: async () => {},
      go: () => {},
    }),
    givePanel({
      kit: () => new Promise(() => {}),
      did: "did:zu:x",
      secret: new Uint8Array(32),
      post: async () => {},
      name: async () => undefined,
      cityOf: async () => undefined,
      done: () => {},
    }).el,
    nameLine({ mine: () => new Promise(() => {}), gardenPath: "/app/garden", go: () => {} }),
  );
  return page;
}
const buttons = (el: HTMLElement): string[] => [...el.querySelectorAll("button")].map((b) => b.textContent ?? "");

beforeAll(async () => {
  await bootL10n();
});

afterEach(() => {
  document.body.replaceChildren();
});

test("a person who reads English gets the desktop and the identity pages in English", () => {
  const page = draw();
  expect(buttons(page)).toEqual(expect.arrayContaining(["Show", "I’ve saved it", "Sign in", "Change in Garden"]));
  expect(page.textContent).toContain("Save your recovery key");
  expect(page.textContent).toContain("Name: …");
  expect([...page.querySelectorAll("input")].map((i) => i.placeholder)).toEqual(
    expect.arrayContaining(["Recovery key", "Handle or identity number", "Paste or type the whole recovery key"]),
  );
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
  const stop = onWords(redraw);

  // Simplified Chinese: the source words.
  await applyLanguages(["zh-Hans"]);
  expect(redraw).toHaveBeenCalledTimes(1);
  expect(document.documentElement.lang).toBe("zh-Hans");
  expect(buttons(page)).toEqual(expect.arrayContaining(["登录", "我已保存"]));
  expect(page.textContent).toContain("保存恢复密钥");
  expect(backTitle(null)).toBe("返回桌面");
  expect(clockOf(new Date(2026, 10, 16, 21, 10).getTime(), new Date(2026, 10, 18, 21, 40).getTime())).toBe("11月16日 21:10");

  // The same words picked again draw nothing again.
  await applyLanguages(["zh-Hans"]);
  expect(redraw).toHaveBeenCalledTimes(1);

  // A language written right to left: the page turns, and the words fall back to English, which this build has.
  await applyLanguages(["ar"]);
  expect(document.documentElement.lang).toBe("ar");
  expect(document.documentElement.dir).toBe("rtl");
  expect(page.textContent).toContain("Save your recovery key");

  // 设置 → 语言 picks through V0.2's language menu, which no longer reloads the page.
  chooseLang("en");
  await vi.waitFor(() => expect(document.documentElement.dir).toBe("ltr"));
  await flush();
  expect(document.documentElement.lang).toBe("en");
  expect(reload).not.toHaveBeenCalled();
  stop();
  vi.unstubAllGlobals();
});
