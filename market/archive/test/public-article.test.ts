// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import { readPublicArticle } from "../src/client/lib/public-article.ts";

const slug = "field-notes-0123456789";
const path = `/archive/b/${slug}`;
const page = new URL(path, location.origin);
const signal = new AbortController().signal;
const markdown = (url: string, lang: string) =>
  new Response(
    `---
title: "Field notes"
url: "${url}"
language: "${lang}"
---

# Field notes

Lead.

Event: [Public event](https://example.test/events/meet.md)

## Arrival

First paragraph.

## Departure

Last paragraph.`,
    { headers: { "Content-Type": "text/markdown; charset=utf-8" } },
  );

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.replaceChildren();
  history.replaceState(null, "", "/");
});

test.each([null, "zh-Hans", "en", "orig"])(
  "reads a matching public edition without credentials or unrelated query parameters (%s)",
  async (language) => {
    const query = language ? `?article=${language}` : "";
    history.replaceState(null, "", `${path}${query}${query ? "&" : "?"}from=home#section`);
    const lang = language === "zh-Hans" ? language : "en";
    const fetcher = vi.fn(async () => markdown(page.href + (language === "en" ? "" : query), lang));
    vi.stubGlobal("fetch", fetcher);
    const result = await readPublicArticle(slug, language, signal);
    expect(result?.lang).toBe(lang);
    expect(result?.article.lead).toBe("Lead.");
    expect(result?.article.sections.map((s) => s.title)).toEqual(["Arrival", "Departure"]);
    expect(fetcher).toHaveBeenCalledWith(
      new URL(`${page.href}.md${query}`),
      expect.objectContaining({ signal, mode: "same-origin", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" }),
    );
  },
);

test("a different route or edition cannot issue a request or supply the opening body", async () => {
  history.replaceState(null, "", `${path}?article=zh-Hans`);
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect(await readPublicArticle("different", "zh-Hans", signal)).toBeUndefined();
  expect(await readPublicArticle(slug, null, signal)).toBeUndefined();
  expect(fetcher).not.toHaveBeenCalled();
  for (const response of [
    markdown(`https://elsewhere.invalid${path}?article=zh-Hans`, "zh-Hans"),
    markdown(`${page.href}-other?article=zh-Hans`, "zh-Hans"),
    markdown(page.href, "en"),
    markdown(`${page.href}?article=zh-Hans`, "en"),
    new Response("<html></html>", { headers: { "Content-Type": "text/html" } }),
    new Response(null, { status: 503 }),
  ]) {
    fetcher.mockResolvedValueOnce(response);
    await expect(readPublicArticle(slug, "zh-Hans", signal)).rejects.toThrow();
  }
});

test("a missing Markdown file does not disprove a public page advertised by the host", async () => {
  history.replaceState(null, "", path);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  expect(await readPublicArticle(slug, null, signal)).toBeUndefined();
  document.head.append(Object.assign(document.createElement("link"), { rel: "alternate", type: "text/markdown", href: `${page.href}.md` }));
  await expect(readPublicArticle(slug, null, signal)).rejects.toThrow();
});
