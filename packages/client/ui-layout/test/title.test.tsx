// @vitest-environment happy-dom

import { cell } from "@pol/app-kit/source";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelector('meta[property="og:site_name"]')?.remove();
  document.head.querySelector('meta[name="pol:tagline"]')?.remove();
  document.title = "";
  history.replaceState(null, "", "/");
});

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
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    if (options.prefix) history.replaceState(null, "", `${options.prefix}/`);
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
      root.layout.go("/");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return seen;
  } finally {
    watch.disconnect();
    await root.fiber.dispose();
  }
}

test("a page can update the tab title in place and the subscription follows only the active page", async () => {
  const root = new Context();
  const label = cell("Original");
  let watching = 0;
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await framed(root, { label: "Zuzalu" });
    const remove = root.layout.page({
      key: "test.title",
      exact: ["/test.title"],
      draws: () => [{ key: "", sub: "" }],
      title: label.getSnapshot,
      titleSource: {
        getSnapshot: label.getSnapshot,
        subscribe(listener) {
          watching++;
          const stop = label.subscribe(listener);
          return () => {
            watching--;
            stop();
          };
        },
      },
    });
    expect(watching).toBe(0);
    root.layout.go("/test.title");
    await vi.waitFor(() => expect(document.title).toBe("Original · Zuzalu"));
    const at = root.layout.panelInfo.getSnapshot();
    expect(watching).toBe(1);
    label.set("Updated");
    await vi.waitFor(() => expect(document.title).toBe("Updated · Zuzalu"));
    expect(root.layout.panelInfo.getSnapshot()).toBe(at);
    root.layout.go("/");
    expect(watching).toBe(0);
    label.set("Next");
    await vi.waitFor(() => expect(document.title).toBe("Zuzalu"));
    root.layout.go("/test.title");
    await vi.waitFor(() => expect(document.title).toBe("Next · Zuzalu"));
    expect(watching).toBe(1);
    remove();
    expect(watching).toBe(0);
  } finally {
    await root.fiber.dispose();
  }
});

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
    "测试城邦 — 一座做东西的城",
    "设置 · 测试城邦",
    "测试城邦 — 一座做东西的城",
  ]);
});

test("the tagline on the city's card here wins over the head's; a card with none says there is none", async () => {
  filled("测试城邦", "旧的副标题");
  expect((await titles("本城", { home: true, card: { name: "测试城邦", tagline: "新的副标题" } })).at(-1)).toBe("测试城邦 — 新的副标题");
  document.title = "";
  expect((await titles("本城", { home: true, card: { name: "测试城邦" } })).at(-1)).toBe("测试城邦");
});

test("a head with no tagline, or none filled: the home page is the name alone", async () => {
  filled("测试城邦");
  expect((await titles("本城", { home: true })).at(-1)).toBe("测试城邦");
});

test("a direct personal link keeps its author title without relabelling the city or another author", async () => {
  filled("River");
  document.title = "River — selected work";
  const meta = document.createElement("meta");
  meta.name = "author";
  meta.content = "River";
  document.head.append(meta);
  history.replaceState(null, "", "/@river");
  const root = new Context();
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await framed(root, { label: "City" });
    root.layout.page({ key: "test.author", prefixes: ["/@"], title: (path) => path.slice(1), draws: () => [{ key: "", sub: "" }] });
    root.layout.go("/@river");
    await vi.waitFor(() => expect(document.title).toBe("River — selected work"));
    root.layout.go("/@reed");
    await vi.waitFor(() => expect(document.title).toBe("@reed"));
    root.layout.go("/");
    await vi.waitFor(() => expect(document.title).toBe("City"));
  } finally {
    await root.fiber.dispose();
    meta.remove();
  }
});

test("a stale personal head from another /@handle never labels a different /@handle or the city home", async () => {
  filled("Kit Mah");
  document.title = "Kit Mah — Functional Medicine";
  const author = document.createElement("meta");
  author.name = "author";
  author.content = "Kit Mah";
  const ogUrl = document.createElement("meta");
  ogUrl.setAttribute("property", "og:url");
  ogUrl.content = "https://zuchiangmai.com/@kitmah";
  document.head.append(author, ogUrl);
  history.replaceState(null, "", "/@ivanmorgunov");
  const root = new Context();
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await framed(root, { label: "ZuChiangMai" });
    root.layout.page({ key: "test.author", prefixes: ["/@"], title: (path) => path.slice(1), draws: () => [{ key: "", sub: "" }] });
    root.layout.go("/@ivanmorgunov");
    await vi.waitFor(() => expect(document.title).toBe("@ivanmorgunov"));
    expect(document.title).not.toContain("Kit Mah");
    root.layout.go("/");
    await vi.waitFor(() => expect(document.title).toBe("ZuChiangMai"));
  } finally {
    await root.fiber.dispose();
    author.remove();
    ogUrl.remove();
  }
});
