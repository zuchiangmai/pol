// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Exhibit, Published } from "../src/model.ts";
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
const PUBLISHED = {
  draft: data.PUBLISHED_DRAFT as never,
  pub: { ...SITE, pending: true },
  shown: { kind: "garden" as const, off: false, hidden: null },
};
const EXHIBITS: readonly Exhibit[] = [
  {
    owner: data.ME,
    handle: "ada",
    name: "阿达",
    bio: "种豆子。",
    kind: "garden",
    at: data.AT,
    site: SITE,
    resident: true,
  },
  {
    owner: "did:zu:eve0000000000000000000000000000000",
    handle: "eve",
    name: "伊芙",
    bio: "独立 HTML 作品",
    kind: "static",
    at: data.AT - 3600_000,
    site: null,
    uploadSrc: "/.well-known/pol-garden/site/eve/",
    resident: false,
  },
];

test("the public plaque only links to the creator, including on a static site", async () => {
  const hall = await page("", { exhibits: EXHIBITS });
  const link = hall.querySelector<HTMLAnchorElement>('.gh-plaque[href="/@eve"]');
  expect(link?.textContent).toContain("伊芙");
  expect(link?.closest(".gh-plaque-row")?.querySelectorAll("button, [role=button], a")).toHaveLength(1);
  expect(hall.querySelector('.gh-hit[href="/@eve"]')).not.toBeNull();
});

const grip = (id: string): string => `[data-block="${id}"] .dr-grip`;

const SCREENS: Readonly<Record<string, () => Promise<HTMLElement>>> = {
  hall: () => page("", { exhibits: EXHIBITS }),
  "hall-empty": () => page("", { exhibits: [] }),
  opening: () => page("", { read: false }),
  editor: () => page("edit"),
  "editor-about": () => page("p/about"),
  "editor-published": () => page("edit", PUBLISHED),
  "editor-style": () => page("edit", {}, (box) => click(box, "[data-paper-btn]")),
  "editor-hand": () => page("edit", {}, (box) => click(box, grip("p1a"))),
  "editor-hand-table": () => page("edit", {}, (box) => click(box, grip("x1a"))),
  "editor-move": () =>
    page("edit", {}, async (box) => {
      await click(box, grip("q1a"));
      await press(box, "移动到…");
    }),
  "editor-slash": () => page("edit", {}, (box) => click(box, '[data-block="e1a"] .dr-plus')),
  upload: () => page("upload"),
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
  test(`花园's screen ${name} is as kept`, async () => {
    const html = kept(await draw());
    if (process.env.KEEP_SCREENS) (await import("node:fs")).writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), html);
    expect(html).toBe(keptFile(name));
  });
}

const sheet = (): HTMLElement => {
  const all = document.querySelectorAll<HTMLElement>(".ui-sheet");
  const last = all[all.length - 1];
  if (!last) throw new Error("no sheet");
  return last;
};

const SHEETS: Readonly<Record<string, () => Promise<unknown>>> = {
  "publish-sheet": () => page("edit", {}, (box) => click(box, ".dr-bar-pub")),
  "published-sheet": () =>
    page("edit", {}, async (box) => {
      await click(box, ".dr-bar-pub");
      await click(sheet(), ".dr-pub-btn");
    }),
  "share-sheet": () => page("edit", PUBLISHED, (box) => click(box, ".dr-bar-share")),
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
};

const keptSheet = (name: string): HTMLElement => {
  const box = document.createElement("div");
  box.innerHTML = keptFile(name);
  return box;
};

for (const [name, open] of Object.entries(SHEETS)) {
  test(`花园's sheet ${name} says what was kept, with its buttons`, async () => {
    await open();
    await act(async () => {});
    const now = sheet();
    if (process.env.KEEP_SCREENS) {
      (await import("node:fs")).writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), kept(now));
    }
    const was = keptSheet(name);
    expect(textOf(now)).toBe(textOf(was));
    expect(buttonsOf(now)).toEqual(buttonsOf(was));
  });
}
