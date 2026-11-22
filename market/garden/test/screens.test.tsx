// @vitest-environment happy-dom
//
// 园地's page and the visitor's page at /@name draw each screen as kept in
// screens/, under the made-up data in screens/data.ts given as sources: a
// change to how a screen looks shows here, and its kept HTML is changed with
// it, on purpose. The sheets are the parts library's Sheet (its frame, its
// title): of them, the words and the buttons are held to what is kept.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Draft, Published, Tree } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { buttonsOf, kept, textOf } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { click, page, press, reader, unmount } = await import("./screens/draw.tsx");

const keptFile = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

let seed = 0;
beforeEach(() => {
  seed = 0;
  // New blocks get ids from the browser's randomness: made the same each time, as the kept screens were.
  vi.spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
    const bytes = array as unknown as Uint8Array;
    for (let i = 0; i < bytes.length; i++) bytes[i] = (seed++ * 7) % 256;
    return array;
  });
});
afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const SITE = data.SITE as unknown as Published;
const HIDDEN: Tree = { id: SITE.id, at: SITE.at, body: { kind: "garden", files: {} } };
const PUBLISHED = {
  draft: data.PUBLISHED_DRAFT as never,
  pub: { ...SITE, pending: true },
  shown: { kind: "garden" as const, off: false, hidden: null },
};
const MINE = {
  ...PUBLISHED,
  mine: {
    site: SITE,
    card: { id: "card", body: { name: "阿达", bio: "种豆子。" } },
    profile: { name: "阿达", bio: "种豆子。" },
    plots: new Map([["", "garden" as const]]),
    hidden: null,
  },
};
const grip = (id: string): string => `[data-block="${id}"] .dr-grip`;

const SCREENS: Readonly<Record<string, () => Promise<HTMLElement>>> = {
  editor: () => page("edit"),
  "editor-about": () => page("p/about"),
  "editor-published": () => page("edit", PUBLISHED),
  "editor-style": () => page("edit", {}, (box) => click(box, '.dr-tbtn[data-garden-guide="theme"]')),
  "editor-hand": () => page("edit", {}, (box) => click(box, grip("p1a"))),
  "editor-hand-table": () => page("edit", {}, (box) => click(box, grip("x1a"))),
  "editor-move": () =>
    page("edit", {}, async (box) => {
      await click(box, grip("q1a"));
      await press(box, "移动到…");
    }),
  "editor-slash": () => page("edit", {}, (box) => click(box, '[data-block="e1a"] .dr-plus')),
  "editor-page-menu": () => page("p/about", {}, (box) => click(box, ".dr-tree .dr-pmore")),
  choose: () => page("", { draft: { ...(data.DRAFT as unknown as Draft), rev: 0 } }),
  opening: () => page("", { read: false }),
  upload: () => page("upload"),
  mine: () => page("", MINE),
  "mine-hidden": () =>
    page("", {
      ...MINE,
      shown: { kind: "", off: true, hidden: HIDDEN },
      mine: { ...MINE.mine, plots: new Map(), hidden: HIDDEN },
    }),
  "mine-upload": () => page("", { ...MINE, mine: { ...MINE.mine, plots: new Map([["", "static" as const]]) } }),
  "read-home": () => reader("ada", { owner: data.ME, site: SITE }),
  "read-about": () => reader("ada/farm", { owner: data.ME, site: SITE }),
  "read-nobody": () => reader("nobody", { owner: data.ME, site: SITE }),
  "read-offline": () => reader("ada", new Error("offline")),
  "read-opening": () => reader("ada", "never"),
  "read-empty": () => reader("ada", { owner: data.ME, site: null }),
  "read-off": () => reader("ada", { owner: data.ME, site: { id: "v", at: data.AT, by: data.ME, off: true, pending: false } }),
  "read-upload": () =>
    reader("ada/a/b", { owner: data.ME, site: null, upload: { src: "/.well-known/pol-garden/site/ada/", name: "阿达" } }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`园地's screen ${name} is as kept`, async () => {
    const html = kept(await draw());
    // KEEP_SCREENS=1 writes what is drawn as kept, when a screen changes on purpose (as the shell's screens do).
    if (process.env.KEEP_SCREENS) (await import("node:fs")).writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), html);
    expect(html).toBe(keptFile(name));
  });
}

/** The sheet on top, as the parts library draws it. */
const sheet = (): HTMLElement => {
  const all = document.querySelectorAll<HTMLElement>(".ui-sheet");
  const last = all[all.length - 1];
  if (!last) throw new Error("no sheet");
  return last;
};
const more = (box: HTMLElement): Promise<void> => click(box, ".dr-top .dr-more");

const SHEETS: Readonly<Record<string, () => Promise<unknown>>> = {
  "gate-sheet": () => page("", { hosted: false }),
  "publish-sheet": () => page("edit", {}, (box) => click(box, ".dr-top .dr-btn.primary")),
  "published-sheet": () =>
    page("edit", {}, async (box) => {
      await click(box, ".dr-top .dr-btn.primary");
      await click(sheet(), "[data-yes]");
    }),
  "share-sheet": () => page("edit", PUBLISHED, (box) => press(box, "分享")),
  "more-sheet": () => page("edit", PUBLISHED, more),
  "more-draft-sheet": () => page("edit", {}, more),
  "history-sheet": () =>
    page("edit", PUBLISHED, async (box) => {
      await more(box);
      await press(sheet(), "历史版本");
    }),
  "restore-sheet": () =>
    page("edit", PUBLISHED, async (box) => {
      await more(box);
      await press(sheet(), "历史版本");
      await press(sheet(), "恢复此版本");
    }),
  "export-sheet": () =>
    page("edit", PUBLISHED, async (box) => {
      await more(box);
      await press(sheet(), "导出");
    }),
  "clear-sheet": () =>
    page("edit", PUBLISHED, async (box) => {
      await more(box);
      await press(sheet(), "清空草稿");
    }),
  "off-sheet": () =>
    page("edit", PUBLISHED, async (box) => {
      await more(box);
      await press(sheet(), "下架");
    }),
  "folder-sheet": () =>
    page("edit", PUBLISHED, async (box) => {
      await more(box);
      await press(sheet(), "上传网站");
    }),
  "video-sheet": () =>
    page("edit", {}, async (box) => {
      await click(box, '[data-block="e1a"] .dr-plus');
      await click(box, '.dr-menu [aria-label="视频"]');
    }),
  "bookmark-sheet": () =>
    page("edit", {}, async (box) => {
      await click(box, '[data-block="e1a"] .dr-plus');
      await click(box, '.dr-menu [aria-label="链接卡片"]');
    }),
  "drop-sheet": () =>
    page("edit", {}, async (box) => {
      await click(box, grip("l1a"));
      await press(box, "删除Del");
    }),
};

/** The kept HTML of a sheet, as an element to read. */
const keptSheet = (name: string): HTMLElement => {
  const box = document.createElement("div");
  box.innerHTML = keptFile(name);
  return box;
};

for (const [name, open] of Object.entries(SHEETS)) {
  test(`园地's sheet ${name} says what was kept, with its buttons`, async () => {
    await open();
    await act(async () => {});
    const now = sheet();
    const was = keptSheet(name);
    expect(textOf(now)).toBe(textOf(was));
    expect(buttonsOf(now)).toEqual(buttonsOf(was));
  });
}
