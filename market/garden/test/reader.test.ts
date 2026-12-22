// @vitest-environment happy-dom

import { runInNewContext } from "node:vm";
import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as residents from "@pol/garden/client";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { sha256, toHex, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as gardenClient from "../src/client/index.ts";
import * as gardenPlugin from "../src/index.ts";
import type { Draft, GardenModel } from "../src/model.ts";
import { PORTFOLIO_BRIDGE } from "../src/portfolio-bridge.ts";
import { transformStaticPageHtml } from "../src/static-baker.ts";

let activeRoot: Context | undefined;
let activeDevice: ReturnType<typeof start> | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await activeRoot?.fiber.dispose();
  activeRoot = undefined;
  activeDevice?.dispose();
  activeDevice = undefined;
  document.body.replaceChildren();
});

test.each([
  [":root{--lib-bg:#0b191e;--lib-ink:#e4eee6;--lib-accent:#efb673}", "#0b191e", "#e4eee6", "#efb673"],
  [":root{--lib-bg:black;--lib-ink:yellow}body{--lib-bg:green;--lib-accent:white}", "green", "yellow", "white"],
  ["body{--paper:navy;--ink:white;--tint:red}", "navy", "white", "red"],
  ["", "#f7f6f1", "#141718", "#1e4885"],
])("the homepage and reader respect author colors and fallbacks for %s", (theme, bg, ink, accent) => {
  const html = transformStaticPageHtml(
    `<style>${theme}body{background:var(--lib-bg,var(--paper,#f7f6f1));color:var(--lib-ink,var(--ink,#141718))}</style><button data-garden-portfolio="events"></button>
    <dialog id="reading"><span aria-current="true"></span></dialog><div class="loc"></div><section data-garden-agenda></section>`,
    {},
    { preview: false, subpage: false },
  );
  document.body.innerHTML = html;
  const reader = document.querySelector("dialog");
  const active = document.querySelector("span");
  if (!reader || !active) throw new Error("Missing the reader");
  for (const element of [document.body, reader]) {
    expect(getComputedStyle(element).backgroundColor).toBe(bg);
    expect(getComputedStyle(element).color).toBe(ink);
  }
  expect(getComputedStyle(active).color).toBe(accent);
  for (const control of document.querySelectorAll(".loc, [data-garden-agenda]")) {
    expect(getComputedStyle(control).color).toBe(ink);
  }
});

test("Studio refreshes legacy portfolio defaults without replacing the creator's style or duplicating the bridge", () => {
  const legacy = `<style>:root{--lib-bg:#0b191e;--lib-font:Georgia;--lib-head:serif}</style>
    <button data-garden-portfolio="articles"></button>
    <style data-portfolio-style>
:where(body){--lib-bg:var(--paper,#f7f6f1);--lib-ink:var(--ink,#141718);--lib-accent:var(--tint,#1e4885);--lib-rule:color-mix(in srgb,var(--lib-ink) 22%,transparent);--lib-head:inherit;--lib-font:"Helvetica Neue",Arial,sans-serif}
body{background:var(--lib-bg);font-family:var(--lib-font)}h1{font-family:var(--lib-head)}</style>
    <h1>Title</h1><script data-portfolio-bridge></script>`;
  const rebaked = transformStaticPageHtml(legacy, {}, { preview: true, subpage: false });
  document.body.innerHTML = rebaked;
  expect(document.querySelectorAll("[data-portfolio-bridge]")).toHaveLength(1);
  expect(getComputedStyle(document.body).backgroundColor).toBe("#0b191e");
  expect(getComputedStyle(document.body).fontFamily).toBe("Georgia");
  const title = document.querySelector("h1");
  if (!title) throw new Error("Missing the title");
  expect(getComputedStyle(title).fontFamily).toBe("serif");
});

function mountReader(html: string) {
  const document = window.document.implementation.createHTMLDocument();
  document.body.innerHTML = html;
  const click = (selector: string) => {
    const button = document.querySelector<HTMLElement>(selector);
    if (!button || button.hidden) throw new Error(selector);
    button.click();
  };
  const parent = {};
  const win = new EventTarget();
  const scroll = vi.fn();
  const onmessage = vi.fn();
  const port = {
    onmessage: undefined as undefined | ((e: { data: unknown }) => void),
    postMessage: onmessage,
    close: vi.fn(),
  };
  const source = PORTFOLIO_BRIDGE.split("<script data-portfolio-bridge>")[1]?.split("</script>")[0];
  if (!source) throw new Error("Missing the reader script");
  runInNewContext(source, {
    window: Object.assign(win, { scrollTo: scroll }),
    parent,
    document,
    location: { hash: "" },
    navigator: { language: "zh-CN" },
    getComputedStyle,
    innerWidth: 800,
    CustomEvent,
    IntersectionObserver,
    requestAnimationFrame,
    setTimeout,
    clearTimeout,
    URL,
    Blob,
    Date,
  });
  win.dispatchEvent(Object.assign(new Event("message"), { source: parent, ports: [port], data: "garden:portfolio:v1" }));
  expect(onmessage).toHaveBeenCalledWith("subscribe");
  const send = (data: unknown) => port.onmessage?.({ data });
  const publish = (events: unknown[]) => send({ events, articles: [] });
  return { document, win, click, scroll, send, publish, onmessage };
}

const rows = "<template><button data-open><strong data-title></strong><span data-action></span></button></template><div data-output></div>";
const pastEvents = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `event/${i + 1}`, title: "Same title", at: count - i, end: count + 1, articles: [] }));

test("the homepage previews three events and a visitor can return from the twentieth and hundredth rows of the full calendar", () => {
  const { document, click, publish, onmessage } = mountReader(
    `<header><span data-locale></span></header><main data-garden-portfolio="events" hidden>${rows}</main>`,
  );
  const count = () => document.querySelectorAll("main [data-open]").length;
  const more = () => document.querySelector("main [data-calendar]")?.textContent;
  publish(pastEvents(3));
  expect(count()).toBe(3);
  expect(more()).toBeUndefined();
  const events = pastEvents(100);
  const article = { id: "article/last?article=", kind: "article", title: "A late edition", at: 101 };
  const upcoming = {
    ...events[0],
    at: Date.now() + 60000,
    end: Date.now() + 120000,
    articles: [{ ...article, id: "article/next?article=" }],
  };
  publish([...events.slice(1), upcoming]);
  expect(count()).toBe(3);
  expect(document.querySelector("main [data-open]")?.getAttribute("data-open")).toBe("event/1");
  expect(more()).toBe("全部 100 场活动");
  click('main [data-open="event/1"]');
  expect(document.querySelector("dialog")?.dataset.page).toBe("event");
  expect(onmessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "read" }));
  click("#reading .lb-close");
  click("header .loc-trigger");
  click('header [data-lang-index="0"]');
  expect(more()).toBe("All 100 events");
  click("header .loc-trigger");
  click('header [data-lang-index="2"]');
  expect(more()).toContain("กิจกรรมทั้งหมด 100");
  click("main [data-calendar]");
  const dialog = document.querySelector("dialog");
  expect(document.querySelectorAll("#reading .lb-event-list")).toHaveLength(2);
  expect(document.querySelectorAll("#reading [data-open]")).toHaveLength(100);
  click('#reading [data-open="event/20"]');
  expect(dialog?.dataset.page).toBe("event");
  click("#reading [data-previous]");
  expect(dialog?.dataset.page).toBe("events");
  expect(document.activeElement?.getAttribute("data-open")).toBe("event/20");
  click('#reading [data-open="event/100"]');
  expect(dialog?.dataset.page).toBe("event");
  publish([upcoming, ...events.slice(1, -1), { ...events.at(-1), articles: [article] }]);
  expect(dialog?.dataset.page).toBe("article");
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 1, ref: article.id });
  click("#reading [data-previous]");
  expect(dialog?.dataset.page).toBe("events");
  click('#reading [data-open="event/100"]');
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 2, ref: article.id });
  publish(events);
  expect(dialog?.open).toBe(false);
  click("main [data-calendar]");
  click('#reading [data-open="event/100"]');
  expect(dialog?.dataset.page).toBe("event");
  publish(events.slice(0, 2));
  expect(dialog?.open).toBe(false);
  expect(count()).toBe(2);
  expect(more()).toBeUndefined();
  publish([]);
  expect(count()).toBe(0);
  expect(document.querySelector("main")?.hidden).toBe(true);
});

test("existing sites can reuse one full-calendar button across additions and withdrawals", () => {
  const { document, win, publish } = mountReader(`<main data-garden-portfolio="events" hidden>${rows}</main>`);
  const main = document.querySelector("main");
  if (!main) throw new Error("Missing the event collection");
  win.addEventListener("garden:portfolio", (update) => {
    if (!(update instanceof CustomEvent)) throw new Error("Missing portfolio");
    const calendar = main.querySelector(".full-calendar");
    if (update.detail.events.length <= 3) calendar?.remove();
    else if (!calendar) main.insertAdjacentHTML("beforeend", '<button class="full-calendar" data-calendar>More</button>');
  });
  for (const count of [4, 20, 3, 5, 0]) {
    publish(pastEvents(count));
    expect(main.querySelectorAll("[data-calendar]")).toHaveLength(count > 3 ? 1 : 0);
    expect(main.hidden).toBe(!count);
    if (count > 3) expect(main.querySelector(".full-calendar")?.textContent).toBe(`全部 ${count} 场活动`);
  }
});

test("event limits are local to each template and leave custom calendars, article lists and the portfolio feed intact", () => {
  const { document, win, publish } = mountReader(
    `<main data-garden-portfolio="events" data-limit="2">${rows}</main>
    <aside data-garden-portfolio="events" data-limit="all">${rows}</aside>
    <section data-garden-portfolio="events">${rows}<button data-calendar>Dates</button></section>
    <article data-garden-portfolio="articles">${rows}</article><div data-lineup="5"></div>`,
  );
  const updates = vi.fn();
  win.addEventListener("garden:portfolio", updates);
  const events = pastEvents(6).map((entry) => ({
    ...entry,
    articles: [{ id: `article/${entry.id}`, kind: "article", title: "Edition", at: entry.at }],
  }));
  publish(events);
  expect(document.querySelectorAll("main [data-open]")).toHaveLength(2);
  expect(document.querySelectorAll("aside [data-open]")).toHaveLength(6);
  expect(document.querySelectorAll("article [data-open]")).toHaveLength(6);
  expect(document.querySelectorAll("aside [data-calendar], article [data-calendar]")).toHaveLength(0);
  expect(document.querySelectorAll("section [data-calendar]")).toHaveLength(1);
  expect(document.querySelector("section [data-calendar]")?.textContent).toBe("Dates");
  expect(document.querySelectorAll("[data-lineup] [data-open]")).toHaveLength(5);
  expect(updates.mock.lastCall?.[0].detail.events).toEqual(events);
});

test("the reader chooses the matching edition, stays on the page and goes home from the author's name or portrait", async () => {
  const { document, click, scroll, send, publish, onmessage } = mountReader(
    '<header><a data-garden-home href="#home"><img data-owner src="a.jpg" alt=""><span>Studio A</span></a><button data-garden-portfolio="articles" hidden></button><button data-garden-portfolio="events" hidden></button><span data-locale></span></header><main data-garden-portfolio="events" hidden><template><button data-open><strong data-title></strong></button></template><div data-output></div></main>',
  );
  const original = { id: "article/a?article=", kind: "article", title: "A <title>", at: 5 };
  const edition = { ...original, id: "article/a?article=zh-Hans", lang: "zh-Hans", title: "读书" };
  const older = { ...original, id: "article/b?article=", at: 2 };
  const entry = { id: "event/first", title: "Same title", at: 1, end: 10, zone: "UTC", articles: [older, original, edition] };
  const empty = { ...entry, id: "event/other", articles: [] };
  const live = { ...entry, id: "event/live", canAttend: true, end: Date.now() + 100000 };
  publish([empty, entry, live]);
  click('header [data-view="events"]');
  click('#reading [data-open="event/first"]');
  const dialog = document.querySelector("dialog");
  expect(dialog?.dataset.page).toBe("article");
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 1, ref: edition.id });
  send({
    type: "content",
    id: 1,
    value: {
      kind: "article",
      article: { title: "读书", sections: [{ title: "前言", paragraphs: [{ kind: "sub", text: "<b>One</b>" }] }] },
    },
  });
  await vi.waitFor(() => expect(document.querySelector(".lb-text h4")?.textContent).toBe("<b>One</b>"));
  expect(document.querySelector("#reading a, #reading audio, #reading iframe, #reading select, #lb-signup,.lb-text b")).toBeNull();
  expect(document.querySelector(".lb-owner")?.innerHTML).toContain("Studio A");
  expect(document.querySelector(".lb-owner img")?.getAttribute("src")).toBe("a.jpg");
  expect(document.querySelectorAll("#reading .loc-trigger")).toHaveLength(1);
  expect(document.querySelector("#reading [data-edition], #reading .lb-choice, #reading .lb-langs")).toBeNull();
  click("#reading .loc-trigger");
  click('#reading [data-lang-index="0"]');
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 2, ref: original.id });
  click("#reading .loc-trigger");
  click('#reading [data-lang-index="1"]');
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 3, ref: edition.id });
  click(".lb-owner span");
  expect(dialog?.open).toBe(false);
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
  expect(document.documentElement.lang).toBe("zh-Hans");
  expect(document.activeElement).toBe(document.querySelector("header a"));
  click('header [data-view="articles"]');
  expect(document.querySelectorAll(".lb-row").length).toBe(2);
  click(".lb-owner img");
  expect(scroll).toHaveBeenCalledTimes(2);
  click('main [data-open="event/other"]');
  expect(dialog?.dataset.page).toBe("event");
  expect(document.querySelector("#lb-signup")).toBeNull();
  click(".lb-close");
  click('main [data-open="event/live"]');
  expect(dialog?.dataset.page).toBe("event");
  expect(onmessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "attend" }));
  click("#lb-signup");
  expect(onmessage).toHaveBeenLastCalledWith({ type: "attend", ref: live.id });
  publish([{ ...live, ended: true, end: 1 }]);
  expect(dialog?.dataset.page).toBe("article");
  expect(document.querySelector("#lb-signup")).toBeNull();
  publish([]);
  expect(dialog?.open).toBe(false);
  expect(document.querySelector("header button[data-view]:not([hidden]),main:not([hidden])")).toBeNull();
});

test.each([
  ["?garden-lang=en", "zh-CN", "en", "Articles"],
  ["?garden-lang=zh", "en-GB", "zh-Hans", "文章"],
  ["?garden-lang=th", "en-US", "th", "บทความ"],
  ["", "zh-TW", "zh-Hans", "文章"],
  ["", "th-TH", "th", "บทความ"],
  ["", "de-DE", "en", "Articles"],
  ["", undefined, "en", "Articles"],
  ["?garden-lang=unknown", "zh-CN", "zh-Hans", "文章"],
] as const)("the thumbnail hint %s and device %s select %s", (search, device, locale, caption) => {
  document.body.innerHTML = '<span data-locale></span><span data-i=\'["Articles","文章","บทความ"]\'></span>';
  const source = PORTFOLIO_BRIDGE.split("<script data-portfolio-bridge>")[1]?.split("</script>")[0];
  if (!source) throw new Error("Missing the reader script");
  const frame = new EventTarget();
  runInNewContext(source, {
    window: frame,
    parent: {},
    document,
    location: { hash: "", search },
    navigator: device ? { language: device } : undefined,
    CustomEvent,
    setTimeout,
    clearTimeout,
    requestAnimationFrame,
  });
  expect(document.documentElement.lang).toBe(locale);
  expect(document.querySelector("[data-i]")?.textContent).toBe(caption);
  expect(document.querySelectorAll(".loc-trigger")).toHaveLength(1);
});

test("events advance automatically from upcoming to live to past across timers and switch across multiple manuscripts", async () => {
  vi.useFakeTimers();
  const base = Date.UTC(2026, 5, 1, 10, 0, 0);
  vi.setSystemTime(base);
  try {
    const { document, click, send, publish, onmessage } = mountReader(
      '<header><button data-garden-portfolio="events" hidden></button><span data-locale></span></header><main data-garden-portfolio="events" hidden><template><button data-open><span data-status></span><strong data-title></strong><span data-action></span></button></template><div data-output></div></main>',
    );
    const dialog = document.querySelector("dialog");
    expect(document.querySelector("main")?.hidden).toBe(true);
    const start = base + 60_000;
    const end = base + 120_000;
    const talk = { id: "event/talk", title: "Live Salon", at: start, end, zone: "UTC", canAttend: true, articles: [] as unknown[] };
    const later = {
      id: "event/later",
      title: "Next Week",
      at: base + 86_400_000,
      end: base + 90_000_000,
      zone: "UTC",
      canAttend: true,
      articles: [] as unknown[],
    };
    publish([later, talk]);
    const row = () => document.querySelector<HTMLButtonElement>('main [data-open="event/talk"]');
    expect(row()?.dataset.state).toBe("upcoming");
    expect(row()?.querySelector("[data-status]")?.textContent).toBe("即将举行");
    expect(row()?.querySelector("[data-action]")?.textContent).toBe("活动详情");
    click('main [data-open="event/talk"]');
    expect(dialog?.dataset.page).toBe("event");
    expect(document.querySelector("#reading .lb-invite .lb-date")?.textContent).toBe("即将举行");
    expect(document.querySelector("#lb-signup")?.textContent).toContain("参加活动");

    vi.advanceTimersByTime(60_010);
    expect(row()?.dataset.state).toBe("live");
    expect(row()?.querySelector("[data-status]")?.textContent).toBe("正在进行");
    expect(row()?.querySelector("[data-action]")?.textContent).toBe("正在进行");
    expect(document.querySelector("#reading .lb-invite .lb-date")?.textContent).toBe("正在进行");
    expect(document.querySelector("#lb-signup")?.textContent).toContain("参与活动");
    click("#reading .lb-close");
    click('header [data-view="events"]');
    expect(document.querySelectorAll("#reading .lb-event-list")).toHaveLength(2);
    expect(document.querySelector("#reading .lb-type")?.textContent).toBe("正在进行");
    click('#reading [data-open="event/talk"]');

    vi.advanceTimersByTime(60_010);
    expect(row()?.dataset.state).toBe("past");
    expect(row()?.querySelector("[data-status]")?.textContent).toBe("已结束");
    expect(row()?.querySelector("[data-action]")?.textContent).toBe("活动详情");
    expect(document.querySelector("#reading .lb-invite .lb-date")?.textContent).toBe("已结束");
    expect(document.querySelector("#lb-signup")).toBeNull();

    const firstEn = { id: "article/first?article=", kind: "article", title: "Part One", at: end + 10 };
    const firstZh = { id: "article/first?article=zh-Hans", kind: "article", lang: "zh-Hans", title: "上篇", at: end + 10 };
    const secondZh = { id: "article/second?article=zh-Hans", kind: "article", lang: "zh-Hans", title: "下篇", at: end + 20 };
    publish([later, { ...talk, articles: [firstEn, firstZh, secondZh] }]);
    expect(row()?.dataset.state).toBe("reading");
    expect(row()?.querySelector("[data-action]")?.textContent).toBe("读文章");
    expect(dialog?.dataset.page).toBe("article");
    expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 1, ref: secondZh.id });
    send({
      type: "content",
      id: 1,
      value: {
        kind: "article",
        article: { title: "下篇", sections: [{ title: "一", paragraphs: [{ kind: "text", text: "正文二" }] }] },
      },
    });
    await vi.waitFor(() => expect(document.querySelector("#reading .lb-sibling")?.textContent).toContain("上篇"));
    expect(document.querySelector("#reading a")).toBeNull();
    click('#reading .lb-sibling[data-open="article/first?article=zh-Hans"]');
    expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 2, ref: firstZh.id });

    publish([later, { ...talk, articles: [secondZh] }]);
    expect(dialog?.open).toBe(false);
    expect(row()?.dataset.state).toBe("reading");
    click('main [data-open="event/talk"]');
    expect(dialog?.dataset.page).toBe("article");
    expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 3, ref: secondZh.id });

    publish([later, { ...talk, articles: [] }]);
    expect(dialog?.open).toBe(false);
    expect(row()?.dataset.state).toBe("past");
    expect(row()?.querySelector("[data-action]")?.textContent).toBe("活动详情");
  } finally {
    vi.useRealTimers();
  }
});

test("reader distinguishes speaker, author and compiler credits and keeps editorial adaptations out of original Articles", async () => {
  const { document, win, click, send, publish, onmessage } = mountReader(
    '<header><a data-garden-home href="#home"><span>Studio A</span></a><button data-garden-portfolio="articles" hidden></button><button data-garden-portfolio="events" hidden></button><span data-locale></span></header><main data-garden-portfolio="events" hidden><template><button data-open><strong data-title></strong><span data-action></span></button></template><div data-output></div></main><section data-garden-portfolio="articles" hidden><template><button data-open><strong data-title></strong></button></template><div data-output></div></section>',
  );
  const updates = vi.fn();
  win.addEventListener("garden:portfolio", updates);
  const compiled = {
    id: "article/comp?article=zh-Hans",
    kind: "article",
    lang: "zh-Hans",
    title: "分享纪要",
    at: 20,
    editorial: true,
  };
  const talk = { id: "event/talk", title: "公共空间对谈", at: 1, end: 10, zone: "UTC", articles: [compiled] };
  publish([talk]);

  expect(document.querySelector<HTMLElement>('header [data-view="articles"]')?.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>('section[data-garden-portfolio="articles"]')?.hidden).toBe(true);
  expect(updates.mock.lastCall?.[0].detail.articles).toEqual([]);
  expect(document.querySelector('main [data-open="event/talk"] [data-action]')?.textContent).toBe("读回顾稿");

  click('main [data-open="event/talk"]');
  const dialog = document.querySelector("dialog");
  expect(dialog?.dataset.page).toBe("article");
  expect(document.querySelector('#reading .lb-bar [data-view="articles"]')).toBeNull();
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 1, ref: compiled.id });
  send({
    type: "content",
    id: 1,
    value: {
      kind: "article",
      article: { title: "分享纪要", sections: [{ title: "开场", paragraphs: [{ kind: "text", text: "现场记录" }] }] },
      attribution: {
        editorial: true,
        credits: [
          { name: "Studio A", role: "speaker", owner: true },
          { name: "林编", role: "editor" },
        ],
        note: "整理自公开讲座录音",
      },
    },
  });
  await vi.waitFor(() => expect(document.querySelector("#reading .lb-source")?.textContent).toBe("整理自公开讲座录音"));
  expect(document.querySelector("#reading .lb-type")?.textContent).toContain("回顾稿");
  expect(document.querySelector('#reading .lb-by [data-role="speaker"] .lb-role')?.textContent).toBe("主讲");
  expect(document.querySelector('#reading .lb-by [data-role="speaker"] [data-garden-home]')?.textContent).toBe("Studio A");
  expect(document.querySelector('#reading .lb-by [data-role="editor"] .lb-role')?.textContent).toBe("整理者");
  expect(document.querySelector('#reading .lb-by [data-role="editor"] .lb-person')?.textContent).toBe("林编");
  expect(document.querySelector("#reading a, .lb-text b")).toBeNull();

  click("#reading .loc-trigger");
  click('#reading [data-lang-index="0"]');
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 2, ref: compiled.id });
  send({
    type: "content",
    id: 2,
    value: {
      kind: "article",
      article: { title: "分享纪要", sections: [{ title: "开场", paragraphs: [{ kind: "text", text: "现场记录" }] }] },
      attribution: {
        editorial: true,
        credits: [
          { name: "Studio A", role: "speaker", owner: true },
          { name: "林编", role: "editor" },
        ],
        note: "整理自公开讲座录音",
      },
    },
  });
  await vi.waitFor(() => expect(document.querySelector("#reading .lb-type")?.textContent).toContain("Recap"));
  expect(document.querySelector('#reading .lb-by [data-role="speaker"] .lb-role')?.textContent).toBe("Speaker");
  expect(document.querySelector('#reading .lb-by [data-role="editor"] .lb-role')?.textContent).toBe("Editor");
  expect(document.querySelector('main [data-open="event/talk"] [data-action]')?.textContent).toBe("Read Recap");
  expect(PORTFOLIO_BRIDGE).not.toMatch(/Write-up|Read write-up|Editorial adaptation|Compiled by|Compiler/i);

  click("#reading .lb-by [data-garden-home]");
  expect(dialog?.open).toBe(false);
  expect(document.activeElement).toBe(document.querySelector("header a"));

  click("header .loc-trigger");
  click('header [data-lang-index="1"]');
  const original = { id: "article/orig?article=zh-Hans", kind: "article", lang: "zh-Hans", title: "本人原创文章", at: 30 };
  send({ events: [talk], articles: [original] });
  expect(document.querySelector<HTMLElement>('header [data-view="articles"]')?.hidden).toBe(false);
  expect(document.querySelectorAll('section[data-garden-portfolio="articles"] [data-open]')).toHaveLength(1);
  click('header [data-view="articles"]');
  expect(document.querySelectorAll("#reading .lb-row")).toHaveLength(1);
  expect(document.querySelector("#reading .lb-row .lb-h")?.textContent).toBe("本人原创文章");
  click('#reading [data-open="article/orig?article=zh-Hans"]');
  expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 3, ref: original.id });
  send({
    type: "content",
    id: 3,
    value: {
      kind: "article",
      article: { title: "本人原创文章", sections: [{ title: "一", paragraphs: [{ kind: "text", text: "原创正文" }] }] },
      attribution: {
        editorial: false,
        credits: [
          { name: "Studio A", role: "author", owner: true },
          { name: "林编", role: "editor" },
        ],
      },
    },
  });
  await vi.waitFor(() => expect(document.querySelector('#reading .lb-by [data-role="author"] .lb-role')?.textContent).toBe("作者"));
  expect(document.querySelector("#reading .lb-type")?.textContent).toContain("文章");
  expect(document.querySelector('#reading .lb-by [data-role="author"] [data-garden-home]')?.textContent).toBe("Studio A");
  expect(document.querySelector('#reading .lb-by [data-role="editor"] .lb-role')?.textContent).toBe("整理者");
  expect(document.querySelector("#reading .lb-source")).toBeNull();
});

test("reader loads event room photos without slides and omits figcaption when caption is empty", async () => {
  const observed: Element[] = [];
  let triggerIntersect: ((entries: Array<{ isIntersecting: boolean; target: Element }>) => void) | undefined;
  class ImmediateObserver {
    constructor(cb: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void) {
      triggerIntersect = cb;
    }
    observe(el: Element) {
      observed.push(el);
    }
    unobserve() {}
    disconnect() {}
  }
  const PrevObserver = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = ImmediateObserver as unknown as typeof IntersectionObserver;
  try {
    const { document, click, send, publish, onmessage } = mountReader(
      `<header><span data-locale></span></header><main data-garden-portfolio="events" hidden>${rows}</main>`,
    );
    const recap = {
      id: "article/recap?article=en",
      kind: "article",
      lang: "en",
      title: "Audio Recap",
      at: 20,
      editorial: true,
    };
    publish([{ id: "event/audio", title: "Evening Session", at: 1, end: 10, zone: "UTC", articles: [recap] }]);
    click('main [data-open="event/audio"]');
    expect(onmessage).toHaveBeenLastCalledWith({ type: "read", id: 1, ref: recap.id });
    const roomPhotoKey = "a".repeat(64);
    send({
      type: "content",
      id: 1,
      value: {
        kind: "article",
        article: {
          title: "Audio Recap",
          sections: [
            {
              title: "Session",
              paragraphs: [
                { kind: "figure", photo: roomPhotoKey, text: "" },
                { kind: "figure", slide: 2, text: "Cohort response curve" },
              ],
            },
          ],
        },
        attribution: { editorial: true, credits: [{ name: "Alice", role: "speaker", owner: true }] },
      },
    });
    await vi.waitFor(() => expect(document.querySelectorAll("#reading figure")).toHaveLength(2));
    const figures = [...document.querySelectorAll("#reading figure")];
    expect(figures[0]?.querySelector("figcaption")).toBeNull();
    expect(figures[0]?.querySelector("img")?.getAttribute("data-photo")).toBe(roomPhotoKey);
    expect(figures[0]?.querySelector("img")?.getAttribute("alt")).toBe("");
    expect(figures[1]?.querySelector("figcaption")?.textContent).toBe("Cohort response curve");
    expect(figures[1]?.querySelector("img")?.getAttribute("data-page")).toBe("2");

    triggerIntersect?.(observed.map((target) => ({ isIntersecting: true, target })));
    expect(onmessage).toHaveBeenCalledWith({ type: "read", id: 2, ref: recap.id, photo: roomPhotoKey });
    expect(onmessage).toHaveBeenCalledWith({ type: "read", id: 3, ref: recap.id, page: 2 });

    const cleanBaked = transformStaticPageHtml(
      "<article><figure><img src='./media/room.jpg' alt='' /><figcaption>   </figcaption></figure><figure><img src='./media/chart.png' alt='Chart' /><figcaption>Chart</figcaption></figure></article>",
      {},
      { preview: false, subpage: true },
    );
    expect(cleanBaked).not.toContain("<figcaption>   </figcaption>");
    expect(cleanBaked).toContain("<figcaption>Chart</figcaption>");
  } finally {
    globalThis.IntersectionObserver = PrevObserver;
  }
});

const TEST_CITY = "did:zu:city-g2";
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf,
  0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

async function mountGardenReader(model: GardenModel): Promise<{ root: Context; frame: Framed }> {
  const root = new Context();
  activeRoot = root;
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: TEST_CITY, label: "ZuChiangMai" });
  await root.use(residents);
  await root.use(gardenClient);
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.garden", model) }, "garden"));
  await vi.waitFor(() => expect(root.slots.entriesOfSlot("garden.reader").length).toBeGreaterThan(0));
  return { root, frame };
}

test("G2 standalone publication directory and article reader work anonymously across static and native sites, inherit visual theme with contrast fallback, collapse multilingual rows, paginate >20 items, switch languages, copy link, and restore scroll + focus on Back", async () => {
  await applyLanguages(["en"]);
  history.replaceState(null, "", "/");
  const lin = "did:web:lin.example";
  const mei = "did:web:mei.example";
  const lowContrast = "did:web:lowcontrast.example";
  const device = start(gardenPlugin, {
    city: TEST_CITY,
    residents: [lin, mei, lowContrast],
    offline: true,
    hangHost: true,
  });
  activeDevice = device;
  const model = device.model<GardenModel>("garden");

  const homeHtml = await device.ctx.files.put(utf8("<!doctype html><h1>Lin Studio</h1>"), "text/html");
  const homeFile = { hash: homeHtml.cid, mime: "text/html", size: homeHtml.size, ...(homeHtml.ref ? { blob: homeHtml.ref } : {}) };
  device.seed(lin, { type: "garden/name", key: "lin", to: TEST_CITY, body: {} });
  device.seed(lin, {
    type: "site/card",
    key: "card",
    to: TEST_CITY,
    body: { name: "Lin Studio", bio: "Notes on architecture.", links: [] },
  });
  device.seed(lin, {
    type: "site/index",
    key: "site",
    to: TEST_CITY,
    body: {
      kind: "static",
      files: { "/index.html": homeFile },
      styleDna: "folio-serif",
      coverSnap: {
        bg: "#102028",
        ink: "#f2f5f3",
        accent: "#e2a856",
        headline: "Lin Studio",
        subline: "Notes on architecture.",
      },
    },
  });

  device.seed(mei, { type: "garden/name", key: "mei", to: TEST_CITY, body: {} });
  device.seed(mei, { type: "site/card", key: "card", to: TEST_CITY, body: { name: "Mei Garden", bio: "Botanical journal.", links: [] } });
  device.seed(mei, {
    type: "site/page",
    key: "home",
    to: TEST_CITY,
    at: 100,
    body: { home: true, title: "Mei Garden", text: "Welcome." },
  });
  device.seed(mei, {
    type: "site/index",
    key: "site",
    to: TEST_CITY,
    at: 110,
    body: {
      kind: "garden",
      root: "home",
      pages: ["home"],
      style: { theme: "paper", font: "song", colors: { bg: "#faf6ee", ink: "#1d1b18", accent: "#8c3b2b" } },
    },
  });

  device.seed(lowContrast, { type: "garden/name", key: "lowcontrast", to: TEST_CITY, body: {} });
  device.seed(lowContrast, {
    type: "site/index",
    key: "site",
    to: TEST_CITY,
    body: {
      kind: "static",
      files: { "/index.html": homeFile },
      coverSnap: { bg: "#ffffff", ink: "#fefefe", accent: "#fffffe", headline: "Low Contrast" },
    },
  });

  const photoStored = await device.ctx.files.put(TINY_PNG, "image/png");
  const companionRef = `${lin}~trail-photo`;
  const companionToken = toHex(sha256(utf8(companionRef)));
  device.seed(lin, {
    type: "arc/file",
    key: "trail-photo",
    to: TEST_CITY,
    body: {
      kind: "image",
      title: "Trail",
      w: 1,
      h: 1,
      file: {
        cid: photoStored.cid,
        type: "image/png",
        size: photoStored.size,
        ...(photoStored.ref ? { blob: photoStored.ref } : {}),
      },
    },
  });

  const putManuscript = async (payload: Record<string, unknown>) => {
    const bytes = utf8(JSON.stringify(payload));
    const stored = await device.ctx.files.put(bytes, "application/json");
    return { cid: stored.cid, size: stored.size, ref: stored.ref };
  };

  const walkEnMs = await putManuscript({
    lang: "en",
    title: "Walking Home",
    lead: "Evening walk notes.",
    sections: [
      {
        title: "Mountain Ridge",
        slide: 0,
        t: 0,
        paragraphs: [
          {
            t: 0,
            kind: "sub",
            text: "Before Sunset",
          },
          {
            t: 1,
            text: "Read related archive and field guide.",
            marks: [[0, 4]],
            links: [
              { start: 5, end: 20, href: "/@lin/articles" },
              { start: 25, end: 36, href: "https://example.org/guide" },
            ],
          },
          {
            t: 2,
            kind: "quote",
            text: "Stone steps hold the warmth.",
            cite: "Notebook IV",
          },
          {
            t: 3,
            kind: "point",
            text: "First lantern",
          },
          {
            t: 4,
            kind: "point",
            text: "Cedar bridge",
          },
          {
            t: 5,
            kind: "step",
            text: "Pack water",
          },
          {
            t: 6,
            kind: "step",
            text: "Leave before dusk",
          },
          {
            t: 7,
            kind: "figure",
            photo: companionToken,
            text: "Trail",
          },
          {
            t: 8,
            kind: "figure",
            photo: photoStored.cid,
            text: "",
          },
        ],
      },
    ],
  });
  const walkZhMs = await putManuscript({
    lang: "zh-Hans",
    title: "山中归途",
    lead: "山行随笔。",
    sections: [{ title: "山脊", slide: 0, t: 0, paragraphs: [{ t: 0, text: "暮色四合。" }] }],
  });

  const ts2026 = Date.UTC(2026, 4, 15, 10, 0, 0);
  const ts2025 = Date.UTC(2025, 10, 2, 9, 0, 0);

  device.seed(lin, {
    type: "arc/article",
    key: "walking-home:en",
    to: TEST_CITY,
    at: ts2026,
    body: {
      kind: "article",
      work: "walking-home",
      title: "Walking Home",
      about: "Evening walk notes.",
      from: [companionRef],
      lang: "en",
      file: walkEnMs.cid,
      size: walkEnMs.size,
      ...(walkEnMs.ref ? { blob: walkEnMs.ref } : {}),
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });
  device.seed(lin, {
    type: "arc/article",
    key: "walking-home:zh-Hans",
    to: TEST_CITY,
    at: ts2026 + 3_600_000,
    body: {
      kind: "article",
      work: "walking-home",
      title: "山中归途",
      about: "山行随笔。",
      from: [companionRef],
      lang: "zh-Hans",
      file: walkZhMs.cid,
      size: walkZhMs.size,
      ...(walkZhMs.ref ? { blob: walkZhMs.ref } : {}),
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });

  const coMs = await putManuscript({
    lang: "en",
    title: "Two Voices",
    lead: "Joint reflection.",
    sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "Written together." }] }],
  });
  device.seed(lin, {
    type: "arc/article",
    key: "two-voices:en",
    to: TEST_CITY,
    at: ts2026 - 86_400_000,
    body: {
      kind: "article",
      work: "two-voices",
      title: "Two Voices",
      about: "Joint reflection.",
      lang: "en",
      file: coMs.cid,
      size: coMs.size,
      ...(coMs.ref ? { blob: coMs.ref } : {}),
      creator: [
        { did: lin, name: "Lin", roleName: "Author" },
        { did: mei, name: "Mei", roleName: "Author" },
      ],
    },
  });

  for (let i = 1; i <= 23; i++) {
    const ms = await putManuscript({
      lang: "en",
      title: `Archive Dispatch ${i}`,
      lead: `Summary ${i}.`,
      sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: `Body ${i}.` }] }],
    });
    device.seed(lin, {
      type: "arc/article",
      key: `dispatch-${i}:en`,
      to: TEST_CITY,
      at: ts2025 - i * 86_400_000,
      body: {
        kind: "article",
        work: `dispatch-${i}`,
        title: `Archive Dispatch ${i}`,
        about: `Summary ${i}.`,
        lang: "en",
        file: ms.cid,
        size: ms.size,
        ...(ms.ref ? { blob: ms.ref } : {}),
        creator: [{ did: lin, name: "Lin", roleName: "Author" }],
      },
    });
  }

  const meiMs = await putManuscript({
    lang: "en",
    title: "Moss & Mist",
    lead: "Highland flora.",
    sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "Ferns after rain." }] }],
  });
  device.seed(mei, {
    type: "arc/article",
    key: "moss-mist:en",
    to: TEST_CITY,
    at: ts2026,
    body: {
      kind: "article",
      work: "moss-mist",
      title: "Moss & Mist",
      about: "Highland flora.",
      lang: "en",
      file: meiMs.cid,
      size: meiMs.size,
      ...(meiMs.ref ? { blob: meiMs.ref } : {}),
      creator: [{ did: mei, name: "Mei", roleName: "Author" }],
    },
  });

  const lowMs = await putManuscript({
    lang: "en",
    title: "Readable Fallback",
    lead: "Contrast guard.",
    sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "Always legible." }] }],
  });
  device.seed(lowContrast, {
    type: "arc/article",
    key: "readable-fallback:en",
    to: TEST_CITY,
    at: ts2026,
    body: {
      kind: "article",
      work: "readable-fallback",
      title: "Readable Fallback",
      about: "Contrast guard.",
      lang: "en",
      file: lowMs.cid,
      size: lowMs.size,
      ...(lowMs.ref ? { blob: lowMs.ref } : {}),
      creator: [{ did: lowContrast, name: "Low Contrast", roleName: "Author" }],
    },
  });

  await device.settle();
  const { root, frame } = await mountGardenReader(model);

  const walkCode = toHex(sha256(utf8("work:walking-home"))).slice(0, 10);
  const coCode = toHex(sha256(utf8("work:two-voices"))).slice(0, 10);
  const meiCode = toHex(sha256(utf8("work:moss-mist"))).slice(0, 10);
  const walkPath = `/@lin/articles/walking-home-${walkCode}`;
  const coPath = `/archive/b/two-voices-${coCode}`;
  const meiPath = `/@mei/articles/moss-mist-${meiCode}`;

  act(() => root.layout.go("/@lin/articles"));
  await vi.waitFor(() => expect(frame.box.querySelector(`a[href="${walkPath}"]`)).not.toBeNull(), { timeout: 5000 });

  const pageEl = frame.box.querySelector<HTMLElement>(".dr-read-page");
  expect(pageEl).not.toBeNull();
  expect(pageEl?.style.getPropertyValue("--c-bg")).toBe("#102028");
  expect(pageEl?.style.getPropertyValue("--c-ink")).toBe("#f2f5f3");
  expect(pageEl?.style.getPropertyValue("--c-accent")).toBe("#e2a856");
  expect(frame.box.querySelector("dialog[open], .gh-shell")).toBeNull();
  expect(frame.box.querySelector('a[href="/@lin"]')?.textContent).toContain("Lin Studio");
  expect(frame.box.querySelector('a[href="/@lin/feed.xml?scope=articles"]')).not.toBeNull();

  const walkLinks = frame.box.querySelectorAll(`a[href^="${walkPath}"]`);
  expect(walkLinks).toHaveLength(1);
  expect(frame.box.querySelector(`a[href="${coPath}"]`)?.textContent).toContain("Two Voices");
  expect(frame.box.textContent).toContain("2026");
  expect(frame.box.textContent).toContain("2025");

  const page1Rows = frame.box.querySelectorAll("[data-publication-row]");
  expect(page1Rows).toHaveLength(20);
  const nextBtn = frame.box.querySelector<HTMLButtonElement>("[data-publication-next]");
  expect(nextBtn).not.toBeNull();
  await act(async () => nextBtn?.click());
  await vi.waitFor(() => expect(frame.box.querySelectorAll("[data-publication-row]")).toHaveLength(5));
  const prevBtn = frame.box.querySelector<HTMLButtonElement>("[data-publication-prev]");
  await act(async () => prevBtn?.click());
  await vi.waitFor(() => expect(frame.box.querySelectorAll("[data-publication-row]")).toHaveLength(20));

  const targetLink = frame.box.querySelector<HTMLAnchorElement>(`a[href="${walkPath}"]`);
  if (!targetLink || !pageEl) throw new Error("Missing target article link");
  targetLink.focus();
  pageEl.scrollTop = 420;
  pageEl.dispatchEvent(new Event("scroll"));
  await act(async () => targetLink.click());

  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe(walkPath));
  await vi.waitFor(() => expect(frame.box.querySelector("article h1")?.textContent).toBe("Walking Home"));

  expect(frame.box.querySelector('a[href="/@lin"]')?.textContent).toContain("Lin Studio");
  expect(frame.box.querySelector('a[href="/@lin/articles"]')).not.toBeNull();
  expect(frame.box.querySelector("article")?.textContent).toContain("Evening walk notes.");
  expect(frame.box.querySelector("article")?.textContent).toContain("Lin");
  expect(frame.box.querySelector("article time")).not.toBeNull();
  expect(frame.box.querySelector("article h2")?.textContent).toBe("Mountain Ridge");
  expect(frame.box.querySelector("article h3")?.textContent).toBe("Before Sunset");
  expect(frame.box.querySelector("article strong")?.textContent).toBe("Read");
  expect(frame.box.querySelector('article a[href="/@lin/articles"]')?.textContent).toBe("related archive");
  expect(frame.box.querySelector('article a[href="https://example.org/guide"]')?.textContent).toBe("field guide");
  expect(frame.box.querySelector("article blockquote")?.textContent).toContain("Stone steps hold the warmth.");
  expect(frame.box.querySelector("article blockquote cite")?.textContent).toBe("Notebook IV");
  expect(frame.box.querySelectorAll("article ul li")).toHaveLength(2);
  expect(frame.box.querySelectorAll("article ol li")).toHaveLength(2);
  const figures = [...frame.box.querySelectorAll("article figure")];
  expect(figures).toHaveLength(2);
  expect(figures[0]?.querySelector("img")?.getAttribute("alt")).toBe("Trail");
  expect(figures[0]?.querySelector("figcaption")?.textContent).toBe("Trail");
  expect(figures[1]?.querySelector("figcaption")).toBeNull();
  expect(frame.box.querySelector('footer a[href="/@lin/feed.xml?scope=articles"]')).not.toBeNull();

  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (txt: string) => void copied.push(txt) },
  });
  const copyBtn = frame.box.querySelector<HTMLButtonElement>("[data-copy-article-link]");
  expect(copyBtn).not.toBeNull();
  await act(async () => copyBtn?.click());
  expect(copied.at(-1)).toContain(walkPath);
  expect(copied.at(-1)).not.toContain("?article=");

  const zhLink = frame.box.querySelector<HTMLAnchorElement>(`a[href="${walkPath}?article=zh-Hans"]`);
  expect(zhLink).not.toBeNull();
  expect(zhLink?.hasAttribute("data-replace")).toBe(true);
  await act(async () => zhLink?.click());
  await vi.waitFor(() => expect(frame.box.querySelector("article h1")?.textContent).toBe("山中归途"));
  expect(root.layout.panelInfo.getSnapshot().search).toBe("?article=zh-Hans");

  await act(async () => copyBtn?.click());
  expect(copied.at(-1)).toContain(`${walkPath}?article=zh-Hans`);

  act(() => root.layout.go(`${walkPath}?article=en`, { replace: true }));
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().search).toBe(""));
  expect(frame.box.querySelector("article h1")?.textContent).toBe("Walking Home");

  await act(async () => {
    history.replaceState({ y: 0 }, "", "/@lin/articles");
    window.dispatchEvent(new PopStateEvent("popstate", { state: { y: 0 } }));
  });
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe("/@lin/articles"));
  await vi.waitFor(() => expect(frame.box.querySelector<HTMLElement>(".dr-read-page")?.scrollTop).toBe(420));
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("href")).toBe(walkPath));

  act(() => root.layout.go(meiPath));
  await vi.waitFor(() => expect(frame.box.querySelector("article h1")?.textContent).toBe("Moss & Mist"));
  const meiPageEl = frame.box.querySelector<HTMLElement>(".dr-read-page");
  expect(meiPageEl?.style.getPropertyValue("--c-bg")).toBe("#faf6ee");
  expect(meiPageEl?.style.getPropertyValue("--c-ink")).toBe("#1d1b18");
  expect(meiPageEl?.style.getPropertyValue("--c-accent")).toBe("#8c3b2b");

  act(() => root.layout.go("/@lowcontrast/articles"));
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Readable Fallback"));
  const lowPageEl = frame.box.querySelector<HTMLElement>(".dr-read-page");
  expect(lowPageEl?.style.getPropertyValue("--c-ink")).not.toBe("#fefefe");
});

test("G2 client path conflict protection preserves custom static and native /articles routes, renders unavailable states for missing/withdrawn/Recap/closed/wrong-author slugs, and reads O(1) manuscript blobs across 100 articles", async () => {
  await applyLanguages(["en"]);
  history.replaceState(null, "", "/");
  const lin = "did:web:lin-perf.example";
  const conflictStatic = "did:web:conflict-static.example";
  const conflictNative = "did:web:conflict-native.example";
  const nosite = "did:web:nosite.example";
  const device = start(gardenPlugin, {
    city: TEST_CITY,
    residents: [lin, conflictStatic, conflictNative, nosite],
    offline: true,
    hangHost: true,
  });
  activeDevice = device;
  const model = device.model<GardenModel>("garden");

  const homeHtml = await device.ctx.files.put(utf8("<!doctype html><h1>Home</h1>"), "text/html");
  const homeFile = { hash: homeHtml.cid, mime: "text/html", size: homeHtml.size, ...(homeHtml.ref ? { blob: homeHtml.ref } : {}) };

  device.seed(lin, { type: "garden/name", key: "lin", to: TEST_CITY, body: {} });
  device.seed(lin, { type: "site/card", key: "card", to: TEST_CITY, body: { name: "Lin", bio: "Writer.", links: [] } });
  device.seed(lin, { type: "site/index", key: "site", to: TEST_CITY, body: { kind: "static", files: { "/index.html": homeFile } } });

  device.seed(conflictStatic, { type: "garden/name", key: "staticcustom", to: TEST_CITY, body: {} });
  device.seed(conflictStatic, {
    type: "site/index",
    key: "site",
    to: TEST_CITY,
    body: {
      kind: "static",
      files: {
        "/index.html": homeFile,
        "/articles.html": homeFile,
        "/articles/custom-piece.html": homeFile,
      },
    },
  });

  device.seed(conflictNative, { type: "garden/name", key: "nativecustom", to: TEST_CITY, body: {} });
  device.seed(conflictNative, {
    type: "site/page",
    key: "home",
    to: TEST_CITY,
    at: 10,
    body: { home: true, title: "Home", text: "Native root." },
  });
  device.seed(conflictNative, {
    type: "site/page",
    key: "articles",
    to: TEST_CITY,
    at: 20,
    body: { title: "Custom Native Articles", text: "Handcrafted native articles page." },
  });
  device.seed(conflictNative, {
    type: "site/index",
    key: "site",
    to: TEST_CITY,
    at: 30,
    body: { kind: "garden", root: "home", pages: ["home", "articles"] },
  });

  device.seed(nosite, { type: "garden/name", key: "nosite", to: TEST_CITY, body: {} });

  const manuscriptCids = new Set<string>();
  const putMs = async (title: string) => {
    const stored = await device.ctx.files.put(
      utf8(JSON.stringify({ lang: "en", title, sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: `${title} body.` }] }] })),
      "application/json",
    );
    manuscriptCids.add(stored.cid);
    return stored;
  };

  for (let i = 1; i <= 100; i++) {
    const ms = await putMs(`Hundred Series ${i}`);
    device.seed(lin, {
      type: "arc/article",
      key: `hundred-${i}:en`,
      to: TEST_CITY,
      at: 1_750_000_000_000 + i * 1000,
      body: {
        kind: "article",
        work: `hundred-${i}`,
        title: `Hundred Series ${i}`,
        about: `Excerpt ${i}.`,
        lang: "en",
        file: ms.cid,
        size: ms.size,
        ...(ms.ref ? { blob: ms.ref } : {}),
        creator: [{ did: lin, name: "Lin", roleName: "Author" }],
      },
    });
  }

  const hiddenMs = await putMs("Withdrawn Story");
  device.seed(lin, {
    type: "arc/article",
    key: "withdrawn-story:en",
    to: TEST_CITY,
    at: 1_750_100_000_000,
    body: {
      kind: "article",
      work: "withdrawn-story",
      title: "Withdrawn Story",
      lang: "en",
      file: hiddenMs.cid,
      size: hiddenMs.size,
      ...(hiddenMs.ref ? { blob: hiddenMs.ref } : {}),
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });
  device.seed(lin, {
    type: "arc/mark",
    key: `${lin}~withdrawn-story:en`,
    to: TEST_CITY,
    at: 1_750_100_005_000,
    body: { to: "hide" },
  });

  const recapMs = await putMs("Panel Recap");
  device.seed(lin, {
    type: "ev/event",
    key: "panel",
    to: TEST_CITY,
    at: 1_750_000_000_000,
    body: { title: "Panel", start: 1_750_000_000_000, end: 1_750_003_600_000, place: "Room A", about: "" },
  });
  device.seed(lin, {
    type: "arc/article",
    key: "panel-recap:en",
    to: TEST_CITY,
    at: 1_750_100_010_000,
    body: {
      kind: "recap",
      event: `${lin}~panel`,
      title: "Panel Recap",
      lang: "en",
      file: recapMs.cid,
      size: recapMs.size,
      ...(recapMs.ref ? { blob: recapMs.ref } : {}),
      creator: [{ did: lin, name: "Lin", roleName: "Speaker" }],
    },
  });

  await device.settle();

  let manuscriptReads = 0;
  const origRead = device.ctx.files.read.bind(device.ctx.files);
  vi.spyOn(device.ctx.files, "read").mockImplementation(async (cid: string) => {
    if (manuscriptCids.has(cid)) manuscriptReads += 1;
    return origRead(cid);
  });

  const { root, frame } = await mountGardenReader(model);

  act(() => root.layout.go("/@staticcustom/articles"));
  await vi.waitFor(() =>
    expect(frame.box.querySelector("iframe.dr-plot-frame")?.getAttribute("src")).toContain("/site/staticcustom/articles"),
  );
  act(() => root.layout.go("/@staticcustom/articles/custom-piece"));
  await vi.waitFor(() =>
    expect(frame.box.querySelector("iframe.dr-plot-frame")?.getAttribute("src")).toContain("/site/staticcustom/articles/custom-piece"),
  );

  act(() => root.layout.go("/@nativecustom/articles"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-article")?.textContent).toContain("Handcrafted native articles page."));

  manuscriptReads = 0;
  const target42Code = toHex(sha256(utf8("work:hundred-42"))).slice(0, 10);
  const target42Path = `/@lin/articles/hundred-42-${target42Code}`;
  act(() => root.layout.go("/@lin/articles"));
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Hundred Series 100"));
  expect(manuscriptReads).toBe(0);

  manuscriptReads = 0;
  act(() => root.layout.go(target42Path));
  await vi.waitFor(() => expect(frame.box.querySelector("article h1")?.textContent).toBe("Hundred Series 42"));
  expect(manuscriptReads).toBe(1);

  const withdrawnCode = toHex(sha256(utf8("work:withdrawn-story"))).slice(0, 10);
  for (const invalidPath of [
    "/@lin/articles/does-not-exist",
    `/@lin/articles/withdrawn-story-${withdrawnCode}`,
    `/@nativecustom/articles/hundred-42-${target42Code}`,
    "/@nosite/articles",
    `/@nosite/articles/hundred-42-${target42Code}`,
  ]) {
    act(() => root.layout.go(invalidPath));
    await vi.waitFor(() => expect(frame.box.querySelector(".dr-none")).not.toBeNull());
    expect(frame.box.querySelector("iframe.dr-plot-frame")).toBeNull();
    expect(frame.box.textContent).not.toContain("Native root.");
  }

  device.seed(lin, { type: "site/index", key: "site", to: TEST_CITY, at: 1_900_000_000_000, body: { off: true } });
  await device.settle();
  act(() => root.layout.go(target42Path));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-none")).not.toBeNull());
  expect(frame.box.querySelector("article h1")).toBeNull();
  void unwrapOutcome;
  void ({} as Draft);
});

test("G3 portfolio-bridge renders semantic <a href> links capped at 3 on homepage sections, negotiates v2 top-level navigation with v1 dialog fallback, keeps Recaps in-dialog with /archive/b/<slug> share link, and restores scroll + focus", async () => {
  const sectionHtml = `
    <header><a data-garden-home href="#home">Lin</a><button type="button" data-garden-portfolio="articles" hidden></button><span data-locale></span></header>
    <main>
      <section data-garden-portfolio="articles" data-limit="3" hidden>
        <div class="sec-head"><h2 data-collection-title></h2><div data-garden-article-links></div></div>
        <template><a class="card" data-open><time data-date></time><h3 data-title></h3><p data-summary></p></a></template>
        <div data-output></div>
      </section>
      <section data-garden-portfolio="events" hidden>
        <h2 data-collection-title></h2>
        <template><button type="button" data-open><time data-date></time><span data-title></span><span data-action></span></button></template>
        <div data-output></div>
      </section>
    </main>`;

  const fourArticles = [1, 2, 3, 4].map((n) => ({
    id: `article/a${n}?article=en`,
    kind: "article" as const,
    lang: "en",
    title: `Original Essay ${n}`,
    lead: `Summary ${n}`,
    at: Date.UTC(2026, 5, 10 - n),
    articleSlug: `original-essay-${n}-code${n}`,
    archivePath: `/archive/b/original-essay-${n}-code${n}`,
    primaryPath: `/@lin/articles/original-essay-${n}-code${n}`,
    primaryHandle: "lin",
  }));
  const recapItem = {
    id: "article/rec1?article=en",
    kind: "article" as const,
    lang: "en",
    title: "Evening Talk Recap",
    at: Date.UTC(2026, 4, 20),
    editorial: true as const,
    archivePath: "/archive/b/evening-talk-recap-9988776655",
  };
  const pastEvent = {
    id: "event/ev1",
    title: "Evening Talk",
    at: Date.UTC(2026, 4, 19, 10, 0),
    end: Date.UTC(2026, 4, 19, 11, 0),
    zone: "UTC",
    articles: [recapItem],
  };

  const v1 = mountReader(sectionHtml);
  v1.send({ events: [pastEvent], articles: [] });
  expect(v1.document.querySelector<HTMLElement>('section[data-garden-portfolio="articles"]')?.hidden).toBe(true);

  v1.send({ events: [pastEvent], articles: fourArticles });
  const v1Section = v1.document.querySelector<HTMLElement>('section[data-garden-portfolio="articles"]');
  expect(v1Section?.hidden).toBe(false);
  const v1Links = [...v1.document.querySelectorAll<HTMLAnchorElement>('section[data-garden-portfolio="articles"] a[data-open]')];
  expect(v1Links).toHaveLength(3);
  expect(v1Links.map((a) => a.getAttribute("href"))).toEqual([
    "/@lin/articles/original-essay-1-code1",
    "/@lin/articles/original-essay-2-code2",
    "/@lin/articles/original-essay-3-code3",
  ]);
  expect(v1.document.querySelector<HTMLAnchorElement>("[data-garden-all-articles]")?.getAttribute("href")).toBe("/@lin/articles");
  expect(v1.document.querySelector<HTMLAnchorElement>("[data-garden-subscribe]")?.getAttribute("href")).toBe("/@lin/feed.xml");

  v1.click('section[data-garden-portfolio="articles"] a[data-open="article/a1?article=en"]');
  expect(v1.onmessage).toHaveBeenLastCalledWith({ type: "read", id: 1, ref: "article/a1?article=en" });
  expect(v1.document.querySelector<HTMLDialogElement>("#reading")?.open).toBe(true);

  const v2 = mountReader(sectionHtml);
  Object.defineProperty(v2.win, "scrollY", { value: 240, configurable: true });

  v2.send({
    type: "host",
    version: 2,
    handle: "lin",
    articlesPath: "/@lin/articles",
    feedPath: "/@lin/feed.xml",
    restore: { scrollTop: 312, focusKey: "article/a2?article=en" },
  });
  v2.send({ events: [pastEvent], articles: fourArticles });

  expect(v2.scroll).toHaveBeenCalledWith(expect.objectContaining({ top: 312 }));
  expect(v2.document.activeElement?.getAttribute("data-open")).toBe("article/a2?article=en");

  v2.click('section[data-garden-portfolio="articles"] a[data-open="article/a1?article=en"]');
  expect(v2.onmessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "open-article",
      ref: "article/a1?article=en",
      lang: "en",
      scrollTop: 240,
      focusKey: "article/a1?article=en",
    }),
  );
  expect(v2.onmessage.mock.lastCall?.[0]).not.toHaveProperty("url");
  expect(v2.document.querySelector<HTMLDialogElement>("#reading")?.open ?? false).toBe(false);

  v2.click("[data-garden-all-articles]");
  expect(v2.onmessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "open-articles",
      scrollTop: 240,
      focusKey: "all-articles",
    }),
  );

  v2.click('section[data-garden-portfolio="events"] [data-open="event/ev1"]');
  expect(v2.onmessage).toHaveBeenLastCalledWith({ type: "read", id: 1, ref: "article/rec1?article=en" });
  v2.send({
    type: "content",
    id: 1,
    value: {
      kind: "article",
      article: { title: "Evening Talk Recap", sections: [{ title: "Notes", paragraphs: [{ kind: "text", text: "Recap body." }] }] },
      attribution: { editorial: true, credits: [{ name: "Lin", role: "speaker", owner: true }] },
    },
  });
  await vi.waitFor(() => expect(v2.document.querySelector<HTMLDialogElement>("#reading")?.open).toBe(true));
  expect(v2.document.querySelector<HTMLAnchorElement>("#reading a.lb-share")?.getAttribute("href")).toBe(
    "/archive/b/evening-talk-recap-9988776655",
  );
});
