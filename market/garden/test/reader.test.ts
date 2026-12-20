// @vitest-environment happy-dom

import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";
import { PORTFOLIO_BRIDGE } from "../src/portfolio-bridge.ts";
import { transformStaticPageHtml } from "../src/static-baker.ts";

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
