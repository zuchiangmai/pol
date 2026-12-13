// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { choose, click, materials, openMenu, page, type, unmount } = await import("./screens/draw.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const kept = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  vi.stubGlobal("IntersectionObserver", undefined);
  const context = new Proxy({}, { get: (_, key) => (key === "measureText" ? () => ({ width: 10 }) : () => undefined) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const pageHtml = (box: HTMLElement): string => lines(box.innerHTML.replace(/\bradix-_r_[0-9a-z]+_/g, "radix-id"));
const ev = `c/${data.EVENT}`;

const blocksView = (box: HTMLElement): void => click(box, ".ar-sp-tools .ar-seg button:nth-child(2)");

const PAGES: Readonly<Record<string, () => Promise<string>>> = {
  home: async () => pageHtml(await page("", { community: true })),
  "home-wide": async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
    return pageHtml(await page("", { community: true, steward: true }));
  },
  "home-empty": async () => pageHtml(await page("", { empty: true })),
  "person-wide": async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
    return pageHtml(await page(`u/${data.ME}`));
  },
  "home-search": async () => pageHtml(await page("", {}, (box) => type(box.querySelector(".ar-search input") as HTMLInputElement, "身份"))),
  "home-me": async () => pageHtml(await page("", { pref: { space: "me" } })),
  "home-blocks": async () => pageHtml(await page("", {}, blocksView)),
  event: async () => pageHtml(await page(ev)),
  "event-no-files": async () => {
    const none = new Set(["bafy-photo", "bafy-cover"]);
    return pageHtml(await page(ev, {}, undefined, [], { useFile: (cid: string) => (cid && !none.has(cid) ? `blob:${cid}` : undefined) }));
  },
  "event-picking": async () =>
    pageHtml(
      await page(ev, {}, async (box) => {
        click(box, ".ar-sel-b");
        await act(async () => {});
        click(box, `[data-block="${data.PHOTO}"] > button.ar-pick`);
      }),
    ),
  topic: async () => pageHtml(await page(`c/${data.TOPIC}`)),
  "topic-other": async () => pageHtml(await page(`c/${data.TOPIC}`, { me: data.ADA })),
  "event-gone": async () => pageHtml(await page(`c/${"9".repeat(64)}`)),
  "block-text": async () => pageHtml(await page(`${ev}/b/${data.TEXT}`)),
  "block-link": async () => pageHtml(await page(`${ev}/b/${data.LINK}`)),
  "block-photo": async () => pageHtml(await page(`b/${data.PHOTO}`)),
  "block-doc": async () => pageHtml(await page(`${ev}/b/${data.DOC}`)),
  "block-audio": async () => pageHtml(await page(`${ev}/b/${data.AUDIO}`)),
  "block-minutes": async () => pageHtml(await page(`${ev}/b/${data.MINUTES}`)),
  "block-private": async () => pageHtml(await page(`c/${data.TOPIC}/b/${data.NOTE}`)),
  "block-kept": async () => pageHtml(await page(`c/${data.TOPIC}/b/${data.KEPT}`)),
  "block-gone": async () => pageHtml(await page(`b/${"9".repeat(64)}`)),
  "block-layer": async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
    return pageHtml(await page(`${ev}/b/${data.PHOTO}`));
  },
  person: async () => pageHtml(await page(`u/${data.ME}`)),
  "person-blocks": async () => pageHtml(await page(`u/${data.ADA}`, {}, blocksView)),
  materials: async () => pageHtml(await materials(data.EVENTS[0]?.ref ?? "")),
  "materials-none": async () => pageHtml(await materials(data.EVENTS[1]?.ref ?? "")),
};

for (const [name, draw] of Object.entries(PAGES)) {
  test(`档案馆's screen ${name} is as kept`, async () => {
    const got = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), got);
    expect(got).toBe(kept(name));
  });
}

async function picks(box: HTMLElement, ids: readonly string[]): Promise<void> {
  click(box, ".ar-sel-b");
  await act(async () => {});
  for (const id of ids) {
    click(box, `[data-block="${id}"] > button.ar-pick`);
    await act(async () => {});
  }
}
const barButton = (box: HTMLElement, words: string): HTMLElement => {
  const found = [...box.querySelectorAll<HTMLElement>(".ui-bulk button")].find((b) => b.textContent === words);
  if (!found) throw new Error(`no button ${words}`);
  return found;
};

const textOf = (html: string): string => {
  const box = document.createElement("div");
  box.innerHTML = html;
  for (const field of box.querySelectorAll("textarea")) field.textContent = "";
  return (box.textContent ?? "").replace(/\s+/g, "");
};
const buttonsOf = (html: string): string[] => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return [...box.querySelectorAll("button")].map((b) => (b.textContent ?? "").replace(/\s+/g, "")).filter(Boolean);
};
const sheetHtml = (): string => (document.querySelector(".ui-sheet") as HTMLElement).outerHTML;

const SHEETS: Readonly<Record<string, () => Promise<void>>> = {
  "add-sheet": async () => {
    await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"));
  },
  "add-sheet-tray": async () => {
    await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"));
    await act(async () => {
      const input = document.querySelector(".aa-in") as HTMLTextAreaElement;
      type(input, "开幕夜的流程");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  },
  "channel-sheet": async () => {
    await page(`u/${data.ME}`, {}, (box) => click(box, ".ar-new-t"));
  },
  "auto-sheet": async () => {
    await page(`c/${data.TOPIC}`, {}, (box) =>
      [...box.querySelectorAll<HTMLElement>(".ar-wh-act button")].find((b) => b.textContent === "自动收录…")?.click(),
    );
  },
  "connect-sheet": async () => {
    await page(`${ev}/b/${data.LINK}`, {}, (box) => click(box, ".ar-btns .btn"));
  },
  "drop-sheet": async () => {
    await page(`${ev}/b/${data.TEXT}`, {}, async (box) => choose(await openMenu(box), "删除…"));
  },
  "minutes-sheet": async () => {
    await page(ev, {}, async (box) => {
      await picks(box, [data.TEXT]);
      barButton(box, "生成纪要").click();
    });
  },
  "poster-sheet": async () => {
    await page(ev, {}, async (box) => {
      await picks(box, [data.PHOTO, data.LINK]);
      barButton(box, "制作海报").click();
    });
  },
  "add-to-several": async () => {
    await page("", {}, async (box) => {
      blocksView(box);
      await act(async () => {});
      await picks(box, [data.LOOSE, data.NOTE, data.PHOTO, data.DOC]);
      barButton(box, "添加到…").click();
    });
  },
};

for (const [name, open] of Object.entries(SHEETS)) {
  test(`档案馆's sheet ${name} says what was kept, with its buttons`, async () => {
    await open();
    const html = sheetHtml();
    if (process.env.KEEP_SCREENS) writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), lines(html));
    const was = kept(name);
    expect(textOf(html)).toBe(textOf(was));
    expect(buttonsOf(html)).toEqual(buttonsOf(was));
  });
}
