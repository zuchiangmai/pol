// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { uploadPrompt } from "../src/client/lib/prompt.ts";
import type { Published } from "../src/model.ts";
import { defaultStudioDraft } from "../src/static-baker.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { click, page, press, settle, unmount } = await import("./screens/draw.tsx");

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const sheet = (): HTMLElement => {
  const all = document.querySelectorAll<HTMLElement>(".ui-sheet");
  const last = all[all.length - 1];
  if (!last) throw new Error("no sheet");
  return last;
};

function type(input: HTMLInputElement, value: string): void {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("the stationery editor draws the masthead, horizontal page tabs, blocks, and minimal top bar", async () => {
  const box = await page("edit");
  expect([...box.querySelectorAll(".dr-tabs .dr-tab")].map((a) => a.textContent)).toEqual(["首页", "关于", "田"]);
  expect((box.querySelector(".dr-mh-name") as HTMLInputElement)?.value).toBe("阿达");
  expect([...box.querySelectorAll(".dr-blocks [data-text]")].map((el) => el.textContent).slice(0, 2)).toEqual([
    "阿达",
    "种豆子，也写字。见我的博客和代码、斜体、划掉。第二行",
  ]);
  expect(box.querySelector(".dr-bar-pub")?.textContent).toBe("发布");
});

test("editing a page's title reaches the model, and publishing goes through the calling-card sheet", async () => {
  const asked: unknown[][] = [];
  const box = await page(
    "p/about",
    {},
    async (b) => {
      const title = b.querySelector(".dr-title") as HTMLElement;
      expect(title.textContent).toBe("关于");
      title.textContent = "关于我";
      title.dispatchEvent(new Event("input", { bubbles: true }));
    },
    asked,
  );
  expect(asked).toContainEqual(["change"]);
  expect(box.querySelector('.dr-tabs .dr-tab[aria-current="page"]')?.textContent).toBe("关于我");

  await click(box, ".dr-bar-pub");
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("发布花园");
  await click(sheet(), ".dr-pub-btn");
  await vi.waitFor(() => expect(asked).toContainEqual(["publish"]));
  await vi.waitFor(() => expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("已发布"));
  expect(sheet().querySelector(".dr-url-text")?.textContent).toBe("localhost:3000/@ada");
  expect(sheet().querySelector('a[href="http://localhost:3000/@ada"]')).not.toBeNull();
});

test("with no name in the city, the calling-card sheet waits for a valid free @name, claims it, then publishes", async () => {
  const asked: unknown[][] = [];
  const box = await page("edit", { handle: "" }, undefined, asked);
  await click(box, ".dr-bar-pub");
  const pubBtn = sheet().querySelector(".dr-pub-btn") as HTMLButtonElement;
  const input = sheet().querySelector(".id-addr input") as HTMLInputElement;
  expect(pubBtn.disabled).toBe(true);
  type(input, "A");
  await vi.waitFor(() => expect(sheet().querySelector(".id-addr-why")?.textContent).toBe("2 到 32 位：小写字母、数字和 -"));
  type(input, "Ada");
  expect(input.value).toBe("ada");
  await vi.waitFor(() => expect(pubBtn.disabled).toBe(false));
  await act(async () => pubBtn.click());
  await vi.waitFor(() => expect(asked).toContainEqual(["publish"]));
  const names = asked.map((a) => a[0]);
  expect(names.indexOf("takeName")).toBeLessThan(names.indexOf("publish"));
  expect(asked).toContainEqual(["takeName", "ada"]);
});

test("the exhibition hall pins My Garden in slot #1 (+ when empty, draft when edited, pinned when published) and filters by search", async () => {
  const SITE = data.SITE as unknown as Published;
  const eve = {
    owner: "did:zu:eve",
    handle: "eve",
    name: "伊芙",
    bio: "静态作品",
    kind: "static" as const,
    at: data.AT - 1000,
    site: null,
    uploadSrc: "/.well-known/pol-garden/site/eve/",
    resident: false,
  };

  const emptyBox = await page("", {
    draft: { ...data.DRAFT, rev: 0 } as never,
    exhibits: [eve],
  });
  expect(emptyBox.querySelectorAll(".gh-card")).toHaveLength(2);
  expect(emptyBox.querySelector(".gh-card-mine .gh-vitrine-add")).not.toBeNull();
  expect(emptyBox.querySelector(".gh-add-label")?.textContent).toBe("创建我的花园");

  await unmount();

  const draftBox = await page("", { exhibits: [eve] });
  expect(draftBox.querySelector(".gh-card-mine .gh-vitrine-draft")).not.toBeNull();
  expect(draftBox.querySelector(".gh-draft-pill")?.textContent).toBe("未发布草稿");

  await unmount();

  const box = await page("", {
    exhibits: [
      { owner: data.ME, handle: "ada", name: "阿达", bio: "种豆子", kind: "garden", at: data.AT, site: SITE, resident: true },
      eve,
    ],
  });
  expect(box.querySelectorAll(".gh-card")).toHaveLength(2);
  expect(box.querySelector(".gh-card-mine .gh-name")?.textContent).toBe("我的花园");
  expect(box.querySelector(".gh-card-mine .gh-visit-btn")?.getAttribute("href")).toBe("/@ada");
  expect(box.querySelector(".gh-count")?.textContent).toBe("2");
  const search = box.querySelector(".gh-search input") as HTMLInputElement;
  type(search, "eve");
  expect(box.querySelectorAll(".gh-card")).toHaveLength(1);
  expect(box.querySelector(".gh-handle")?.textContent).toBe("@eve");
});

test("featured exhibits stay ordered in the hall without rendering a Featured badge overlay", async () => {
  const asked: unknown[][] = [];
  const eve = {
    owner: "did:zu:eve",
    handle: "eve",
    name: "伊芙",
    bio: "静态作品",
    kind: "static" as const,
    at: data.AT - 1000,
    site: null,
    uploadSrc: "/.well-known/pol-garden/site/eve/",
    resident: false,
    featured: true,
  };
  const box = await page(
    "",
    {
      canFeature: true,
      featuredHandles: ["eve"],
      exhibits: [eve],
    },
    undefined,
    asked,
  );
  expect(box.querySelector(".gh-feat-badge")).toBeNull();
  const eveCard = box.querySelector('.gh-plaque[href="/@eve"]')?.closest(".gh-card");
  expect(eveCard).not.toBeNull();
  expect(eveCard?.querySelector(".gh-vitrine")?.textContent).not.toContain("精选");
  await click(box, ".gh-curate-btn");
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("精选花园排位");
  expect(sheet().querySelector(".gs-sec-hint")).toBeNull();
  expect(sheet().textContent).not.toContain("标识");
  await click(sheet(), ".dr-pub-btn");
  await vi.waitFor(() => expect(asked).toContainEqual(["setFeatured", ["eve"]]));
});

test("in a closed city the hall, the editor and the webpage studio show what is there and nothing that publishes; reopened, it is back", async () => {
  const SITE = data.SITE as unknown as Published;
  const open = { did: data.CITY, name: "本城", loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: data.AT });
  const over = { useCity: hookOf(city) };
  const mine = {
    owner: data.ME,
    handle: "ada",
    name: "阿达",
    bio: "种豆子",
    kind: "garden" as const,
    at: data.AT,
    site: SITE,
    resident: true,
  };
  const live = { draft: data.PUBLISHED_DRAFT as never, pub: SITE, shown: { kind: "garden" as const, off: false, hidden: null } };

  const empty = await page("", { draft: { ...data.DRAFT, rev: 0 } as never }, undefined, undefined, over);
  expect(empty.querySelector(".gh-card-mine")).toBeNull();
  expect(empty.querySelector(".gh-add-label")).toBeNull();
  await unmount();
  const drafted = await page("", {}, undefined, undefined, over);
  expect(drafted.querySelector(".gh-vitrine-draft")).toBeNull();
  await unmount();
  const hall = await page("", { exhibits: [mine] }, undefined, undefined, over);
  expect(hall.querySelector(".gh-card-mine")).toBeNull();
  expect(hall.querySelector(".gh-plaque")?.getAttribute("href")).toBe("/@ada");
  await unmount();

  const edit = await page("edit", live, undefined, undefined, over);
  expect(edit.querySelector(".dr-mh-name")).not.toBeNull();
  expect(edit.querySelector(".dr-bar-pub, .dr-bar-share")).toBeNull();
  expect(edit.querySelector(".dr-closed")?.textContent).toBe("这座城已关闭，不能再发布。");
  expect(edit.querySelector("button.dr-mh-handle")).toBeNull();
  expect(edit.querySelector(".dr-mh-handle")?.textContent).toBe("@ada");
  const more = edit.querySelector('.dr-bar-ico[aria-label="更多"]') as HTMLElement;
  await act(async () => more.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })));
  await settle();
  expect(document.body.textContent).not.toContain("撤下花园");
  expect(document.body.textContent).toContain("历史版本");
  await unmount();
  document.body.replaceChildren();

  const upload = await page("upload", {}, undefined, undefined, over);
  expect(upload.querySelector(".gs-composer")).toBeNull();
  expect(upload.querySelector(".dr-bar-pub, .dr-bar-share")).toBeNull();
  expect(upload.querySelector(".dr-closed")?.textContent).toBe("这座城已关闭，不能再发布。");

  act(() => city.set(open));
  expect(upload.querySelector(".gs-composer")).not.toBeNull();
  expect(upload.querySelector(".dr-bar-pub")).not.toBeNull();
  expect(upload.querySelector(".dr-closed")).toBeNull();
});

test("creator studio unifies Home, Write, and Style without dual-track header switches and opens Tiptap writer with reader preview", async () => {
  const asked: unknown[][] = [];
  const box = await page(
    "studio",
    {
      hostedEvents: [
        {
          id: "did:zu:ada/ev1",
          title: "清迈声音漫步",
          date: "2026/12/06",
          startMs: 1_796_500_000_000,
          place: "4Seas 庭院",
          note: "主理人",
          enabled: true,
        },
      ],
    },
    undefined,
    asked,
  );
  expect(box.querySelector(".dr-mode-switch")).toBeNull();
  expect([...box.querySelectorAll(".gs-mod-tab")].map((el) => el.textContent?.replace(/\d+$/, ""))).toEqual(["主页", "写文章", "风格"]);
  expect(box.querySelector(".gs-composer")).toBeNull();
  expect(box.textContent).toContain("清迈声音漫步");

  expect(box.querySelector(".gs-grid")?.classList.contains("zen")).toBe(false);
  await press(box, "收起侧边栏");
  expect(box.querySelector(".gs-grid")?.classList.contains("zen")).toBe(true);
  await press(box, "展开侧边栏");
  expect(box.querySelector(".gs-grid")?.classList.contains("zen")).toBe(false);

  await press(box, "写新文章");
  expect(box.querySelector(".gs-writer-desk")).not.toBeNull();
  expect(box.querySelector(".gs-tiptap-surface .tiptap")).not.toBeNull();
  await press(box, "收起侧边栏");
  expect(box.querySelector(".gs-grid")?.classList.contains("zen")).toBe(true);
  await press(box, "预览读者视角");
  expect(box.querySelector(".gs-writer-desk .gs-site-iframe")).not.toBeNull();
  await press(box, "继续写字");
  await press(box, "返回主页预览");
  expect(box.querySelector(".gs-writer-desk")).toBeNull();
  expect(box.querySelector(".gs-grid")?.classList.contains("zen")).toBe(true);
  await press(box, "展开侧边栏");
  expect(box.querySelector(".gs-grid")?.classList.contains("zen")).toBe(false);

  await press(box, "风格");
  expect(box.querySelector(".gs-composer")).not.toBeNull();
  expect(box.querySelector(".dr-ai-prompt")).toBeNull();
  await press(box, "查看提示词");
  const prompt = box.querySelector(".dr-ai-prompt")?.textContent;
  expect(prompt).toContain(".zip");
  expect(prompt).toContain("只用我同意公开的素材");
  expect(prompt).toContain("只问一次");
  expect(prompt).toContain("发布前必须得到我明确同意");
  expect(prompt).not.toMatch(/每轮只问|得到同意后再制作|可访问的既往对话/);
});

test("a block's menu turns a paragraph into a heading, and the slash menu puts a divider in", async () => {
  const box = await page("edit", {}, async (b) => {
    await click(b, '[data-block="p1a"] .dr-grip');
    await press(b, "转换为文本");
  });
  await press(box, "标题 2##");
  await settle();
  expect(box.querySelector('[data-block="p1a"]')?.className).toContain("dr-h2");
  await click(box, '[data-block="e1a"] .dr-plus');
  await click(box, '.dr-menu [aria-label="分隔线"]');
  expect(box.querySelectorAll(".dr-blocks .dr-divider").length).toBe(2);
});

test("an editor that goes while a blur waits to settle takes its waits with it", async () => {
  const box = await page("edit", {}, (b) => click(b, '[data-block="e1a"] .dr-plus'));
  const waits = vi.spyOn(globalThis, "setTimeout");
  const cleared = vi.spyOn(globalThis, "clearTimeout");
  const text = box.querySelector(".dr-menu")?.closest("[data-block]")?.querySelector<HTMLElement>("[data-text]");
  await act(async () => {
    text?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  const pending = [120, 150].map((delay): unknown => waits.mock.results[waits.mock.calls.findIndex((call) => call[1] === delay)]?.value);
  expect(pending.every((timer) => timer !== undefined)).toBe(true);
  await unmount();
  const gone = new Set<unknown>(cleared.mock.calls.map((call) => call[0]));
  expect(pending.every((timer) => gone.has(timer))).toBe(true);
});

test("an imported homepage continues in the enabled personal assistant only for a coordinator", async () => {
  const city = cell<CityNow>({ did: data.CITY, loaded: true, name: "City", resident: true, roles: [] });
  const app = { id: "demos", name: "demos", title: "Assistant", publisher: "pol", enabled: true };
  const apps = cell([app]);
  const go = vi.fn();
  const studio = { ...defaultStudioDraft({ now: data.AT }), externalHtml: "<html><body><p>Home</p></body></html>" };
  const box = await page("upload", { studio }, undefined, undefined, { go, useCity: hookOf(city), useApps: hookOf(apps) });
  expect(box.querySelector(".gs-composer")).toBeNull();
  const action = ".gs-card-sec button.gs-mini-btn.on";
  expect(box.querySelector(action)).toBeNull();
  act(() => city.set({ ...city.getSnapshot(), roles: ["coordinator"] }));
  await click(box, action);
  expect(go).toHaveBeenCalledWith("/demos/garden");
  act(() => apps.set([{ ...app, enabled: false }]));
  expect(box.querySelector(action)).toBeNull();
});

test("the homepage editor can hide inherited contacts and add a business email", async () => {
  const links = [{ label: "Site", url: "https://public.example" }];
  const box = await page("studio", { mine: { card: { id: "card", body: { name: "Writer", bio: "", links } } } });
  expect(box.querySelector(".gs-link-chip")?.textContent).toContain("Site");
  await click(box, ".gs-chip-del");
  expect(box.querySelector(".gs-link-chip")).toBeNull();
  await click(box, ".gs-chip-row .gs-mini-btn");
  const [label, address] = box.querySelectorAll<HTMLInputElement>(".gs-inline-form input");
  if (!label || !address) throw new Error("Missing homepage contact inputs");
  type(label, "Booking");
  type(address, "mailto:bad");
  await click(box, ".gs-inline-form [type=submit]");
  expect(box.querySelector(".gs-link-chip")).toBeNull();
  type(address, "artist+work@example.org");
  await click(box, ".gs-inline-form [type=submit]");
  expect(box.querySelector(".gs-link-chip")?.textContent).toContain("Booking");
  expect(box.querySelector(".gs-link-chip")?.getAttribute("title")).toBe("mailto:artist+work@example.org");
});

test("the article link sheet accepts a bare address and keeps malformed mail links out", async () => {
  const box = await page("studio");
  await press(box, "写新文章");
  await click(box, ".gs-writer-desk button[aria-label='插入链接']");
  const input = sheet().querySelector<HTMLInputElement>(".dr-form-sheet input");
  if (!input) throw new Error("Missing article link field");
  type(input, "mailto:artist@example.org?bcc=other@example.org");
  await click(sheet(), ".dr-form-sheet [type=submit]");
  expect(sheet().querySelector("[role=alert]")).not.toBeNull();
  type(input, "artist@example.org");
  expect(input.checkValidity()).toBe(true);
  await click(sheet(), ".dr-form-sheet [type=submit]");
  expect(document.querySelector(".dr-form-sheet")).toBeNull();
});

test("the external design brief starts a private draft and reserves consent for publication", () => {
  const prompt = uploadPrompt((s) => s);
  expect(prompt).toContain("approved for public use");
  expect(prompt).toContain("Never search past conversations or private records");
  expect(prompt).toContain("what makes my work distinctive");
  expect(prompt).toContain("Keep events off the opening screen");
  expect(prompt).toContain("official website");
  expect(prompt).toContain("ask once and keep drafting without it");
  expect(prompt).toContain("Publish only with my explicit approval");
  expect(prompt).not.toMatch(/per round|discuss first|build only after/);
  expect(prompt).toContain("self-contained index.html");
  expect(prompt).toContain("test desktop and mobile layout");
});
