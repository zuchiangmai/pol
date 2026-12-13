// @vitest-environment happy-dom

import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";
import { PORTFOLIO_BRIDGE } from "../src/portfolio-bridge.ts";

const click = (selector: string) => {
  const button = document.querySelector<HTMLElement>(selector);
  if (!button || button.hidden) throw new Error(selector);
  button.click();
};

test("the reader chooses the matching edition, stays on the page and goes home from the author's name or portrait", async () => {
  document.body.innerHTML =
    '<header><a data-garden-home href="#home"><img data-owner src="a.jpg" alt=""><span>Studio A</span></a><button data-garden-portfolio="articles" hidden></button><button data-garden-portfolio="events" hidden></button><span data-locale></span></header><main data-garden-portfolio="events" hidden><template><button data-open><strong data-title></strong></button></template><div data-output></div></main>';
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
  });
  win.dispatchEvent(Object.assign(new Event("message"), { source: parent, ports: [port], data: "garden:portfolio:v1" }));
  expect(onmessage).toHaveBeenCalledWith("subscribe");
  const original = { id: "article/a?article=", kind: "article", title: "A <title>", at: 5 };
  const edition = { ...original, id: "article/a?article=zh-Hans", lang: "zh-Hans", title: "读书" };
  const older = { ...original, id: "article/b?article=", at: 2 };
  const entry = { id: "event/first", title: "Same title", at: 1, end: 10, zone: "UTC", articles: [older, original, edition] };
  const send = (data: unknown) => port.onmessage?.({ data });
  const publish = (events: unknown[]) => send({ events, articles: [] });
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
