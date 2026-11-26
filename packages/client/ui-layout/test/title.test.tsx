// @vitest-environment happy-dom
//
// The tab's title, as the frame names it (frame.tsx Arrival, client/index.ts): the page's name and the city's.
// While the city's name is not known here, the name the page's head came with (og:site_name, which the host
// writes from the city's card, @pol/city-head, zumind 0173); 本城 only when the head named none, or when the page
// shows another city at its prefix, whose name the site's head is not.

import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

// The words are the source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelector('meta[property="og:site_name"]')?.remove();
  document.head.querySelector('meta[name="pol:tagline"]')?.remove();
  document.title = "";
  history.replaceState(null, "", "/");
});

/** The page's head as the host filled it: the city's name in og:site_name, its tagline in pol:tagline (zumind 0180). */
function filled(name: string, tagline?: string): void {
  const meta = (attr: string, key: string, content: string): void => {
    const el = document.createElement("meta");
    el.setAttribute(attr, key);
    el.setAttribute("content", content);
    document.head.append(el);
  };
  meta("property", "og:site_name", name);
  if (tagline !== undefined) meta("name", "pol:tagline", tagline);
}

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

/**
 * Every title the frame put in the tab, in order, until a page of `page`'s name is drawn under the city `label` (the
 * frame's first page, at the address the test starts on, is the page not found).
 */
async function titles(
  label: string,
  options: { readonly page?: string; readonly prefix?: string; readonly home?: boolean; readonly card?: Record<string, string> } = {},
): Promise<string[]> {
  const seen: string[] = [];
  const watch = new MutationObserver(() => {
    if (seen[seen.length - 1] !== document.title) seen.push(document.title);
  });
  watch.observe(document.head, { subtree: true, childList: true, characterData: true });
  const root = new Context();
  try {
    await root.plugin(ViewService);
    await root.plugin(renderer);
    await root.plugin(locale);
    if (options.prefix) history.replaceState(null, "", `${options.prefix}/`);
    // The city's card as this device holds it: ui-city reads its tagline from there.
    const card = options.card;
    if (card !== undefined) {
      root.provide("store");
      root.set("store", { query: async () => [{ header: { by: CITY, to: CITY, type: "pol/city", key: "card" }, body: card }] });
    }
    const frame = await framed(root, { label, other: options.prefix !== undefined, ...(card ? { city: CITY } : {}) }, options.prefix);
    if (options.page !== undefined) {
      const page = options.page;
      root.layout.page({ key: "test.named", prefixes: ["/test.named/"], title: () => page, draws: () => [{ key: "", sub: "" }] });
      root.layout.go("/test.named/1");
    } else frame.open("");
    await vi.waitFor(() => expect(document.title).not.toBe(""), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (options.home) {
      // Back to the home page from that one.
      root.layout.go("/");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return seen;
  } finally {
    watch.disconnect();
    await root.fiber.dispose();
  }
}

test("the city's name not known here: the tab is the name the page's head came with, never 本城", async () => {
  filled("测试城邦");
  const seen = await titles("本城");
  expect(seen.at(-1)).toBe("测试城邦");
  expect(seen.filter((title) => title.includes("本城"))).toEqual([]);
});

test("another page: its name and the head's city name", async () => {
  filled("测试城邦");
  const seen = await titles("本城", { page: "设置" });
  expect(seen.at(-1)).toBe("设置 · 测试城邦");
  expect(seen.filter((title) => title.includes("本城"))).toEqual([]);
});

test("the city's name known here wins over the head's", async () => {
  filled("测试城邦");
  const seen = await titles("清迈城");
  expect(seen.at(-1)).toBe("清迈城");
  expect(seen.filter((title) => title.includes("测试城邦"))).toEqual([]);
});

test("a head that names no city: 本城, as before", async () => {
  expect((await titles("本城")).at(-1)).toBe("本城");
});

test("a page that shows another city at its prefix: the site's head is not that city's name", async () => {
  filled("测试城邦");
  const seen = await titles("本城", { prefix: "/other.city" });
  expect(seen.at(-1)).toBe("本城");
  expect(seen.filter((title) => title.includes("测试城邦"))).toEqual([]);
});

test("a head with a tagline: the home page is the name and tagline, from the start and after a move back; another page the name", async () => {
  filled("测试城邦", "一座做东西的城");
  expect(await titles("本城", { page: "设置", home: true })).toEqual([
    "测试城邦 · 一座做东西的城",
    "设置 · 测试城邦",
    "测试城邦 · 一座做东西的城",
  ]);
});

test("the tagline on the city's card here wins over the head's; a card with none says there is none", async () => {
  filled("测试城邦", "旧的副标题");
  expect((await titles("本城", { home: true, card: { name: "测试城邦", tagline: "新的副标题" } })).at(-1)).toBe("测试城邦 · 新的副标题");
  document.title = "";
  expect((await titles("本城", { home: true, card: { name: "测试城邦" } })).at(-1)).toBe("测试城邦");
});

test("a head with no tagline, or none filled: the home page is the name alone", async () => {
  filled("测试城邦");
  expect((await titles("本城", { home: true })).at(-1)).toBe("测试城邦");
});
