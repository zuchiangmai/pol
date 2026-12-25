import { cleanManuscript, siteBundlePaths, siteEntryPath } from "@pol/app-kit";
import { compilePersonalStaticSite } from "@pol/app-kit/garden-compiler";
import { expect, test } from "vitest";
import { bakeTemplate, renderLiveHome, renderSampleHome, showsLive } from "../src/live-template.ts";

const at = Date.UTC(2026, 11, 20, 9);
const day = 86_400_000;

test("a delivered site is the four templates, or one plain page, with public assets beside them", () => {
  expect(siteBundlePaths(["site/dist/home.html", "site/dist/post.html", "site/dist/media/a.png"])).toEqual([
    "/home.html",
    "/post.html",
    "/media/a.png",
  ]);
  expect(siteBundlePaths(["dist/index.html", "dist/home.html", "dist/tag.html", "dist/page.html"])).toHaveLength(4);
  expect(siteBundlePaths(["index.html", "cover.jpg"])).toEqual(["/index.html", "/cover.jpg"]);
  expect(siteEntryPath(["/index.html", "/home.html"])).toBe("/home.html");
  expect(siteEntryPath(["/index.html"])).toBe("/index.html");
  for (const paths of [
    [],
    ["cover.jpg"],
    ["post.html", "page.html"],
    ["index.html", "post.html"],
    ["home.html", "draft.html"],
    ["home.html", "notes.md"],
    ["home.html", ".env.js"],
    ["dist/home.html", "cover.jpg"],
    ["home.html", "nested/index.html"],
    ["home.html", "/home.html"],
    ["home.html", "a?.png"],
  ])
    expect(siteBundlePaths(paths), paths.join()).toBeUndefined();
});

test("settled values become plain text while the live lists stay for the city to fill in", () => {
  const template = `<h1>{{profile.name}}</h1>{{! note }}{{^hasLinks}}none{{/hasLinks}}{{#hasLinks}}{{#links}}<a href="{{&url}}">{{label}}</a>{{/links}}{{/hasLinks}}
{{#hasEvents}}{{#events}}<b>{{title}}</b>{{^isPast}}{{profile.name}}{{/isPast}}{{/events}}{{/hasEvents}}<i>{{&site.basePath}}</i>`;
  const baked = bakeTemplate(template, {
    profile: { name: "Alice {{site.handle}} <3" },
    hasLinks: true,
    links: [
      { label: "Mail & more", url: "mailto:alice@example.com?a=1&b=2" },
      { label: "Site", url: "https://example.com" },
    ],
  });
  expect(
    baked,
  ).toBe(`<h1>Alice &#123;&#123;site.handle}} &lt;3</h1><a href="mailto:alice@example.com?a=1&b=2">Mail &amp; more</a><a href="https://example.com">Site</a>
{{#hasEvents}}{{#events}}<b>{{title}}</b>{{^isPast}}Alice &#123;&#123;site.handle}} &lt;3{{/isPast}}{{/events}}{{/hasEvents}}<i>{{&site.basePath}}</i>`);
  expect(renderSampleHome(baked, at)).toContain("<b>Sample workshop</b>Alice &#123;&#123;site.handle}} &lt;3");
});

test("a homepage counts as live only when it lists the collection itself", () => {
  expect(showsLive("{{#events}}{{title}}{{/events}}", "events")).toBe(true);
  expect(showsLive("{{# hasEvents }}{{/hasEvents}}", "events")).toBe(true);
  expect(showsLive("{{#posts}}{{title}}{{/posts}}", "articles")).toBe(true);
  expect(showsLive("{{#recaps}}{{title}}{{/recaps}}", "articles")).toBe(false);
  expect(showsLive('<section data-garden-portfolio="events"></section>', "events")).toBe(false);
});

test("the preview shows each event and article exactly as the city publishes it", async () => {
  const event = ["title", "summary", "date", "startIso", "endIso", "startMs", "endMs", "place", "status", "recapTitle", "actionLabel"];
  const flags = ["hasSummary", "hasPlace", "isUpcoming", "isLive", "isPast", "hasRecap", "allDay"];
  const work = ["workKind", "kindLabel", "typeLabel", "title", "summary", "date", "publishedIso", "lang", "postClass", "slug"];
  const workFlags = ["hasSummary", "isArticle", "isRecap", "featured", "hasCover", "hasEvent"];
  const show = (names: string[], tests: string[]) =>
    names.map((name) => `${name}={{${name}}};`).join("") + tests.map((name) => `{{#${name}}}${name};{{/${name}}}`).join("");
  const template = `<html><head></head><body><main>{{profile.name}}|{{profile.tagline}}|{{profile.kicker}}|{{site.title}}|{{site.articlesLabel}}
{{#hasEvents}}{{#events}}<p>${show(event, flags)}</p>{{/events}}{{/hasEvents}}
{{#hasArticles}}{{#articles}}<p>${show(work, workFlags)}</p>{{/articles}}{{/hasArticles}}
{{#hasRecaps}}{{#recaps}}<p>${show(work, workFlags)}</p>{{/recaps}}{{/hasRecaps}}
{{#hasPosts}}{{#posts}}<p>{{title}}</p>{{/posts}}{{/hasPosts}}</main></body></html>`;
  const manuscript = (text: string) =>
    cleanManuscript({ title: text, sections: [{ slide: 0, t: 0, title: "", paragraphs: [{ t: 0, text }] }] });
  const works = [
    { id: "first-essay", kind: "article" as const, title: "First essay", summary: "On paths", at: at - 9 * day },
    { id: "talk-recap", kind: "recap" as const, title: "Talk recap", summary: "What was said", at: at - 2 * day },
  ];
  const events = [
    { id: "next", title: "Next & last", start: at + day, end: at + day + 1, place: "Hall", summary: "Soon" },
    { id: "now", title: "Now", start: at - 1000, end: at + 1000 },
    { id: "talk", title: "Talk", start: at - 3 * day, end: at - 3 * day + 1, recap: { title: "Talk recap" } },
  ];
  const site = await compilePersonalStaticSite({
    handle: "alice",
    did: "did:zu:alice",
    siteOrigin: "https://example.com",
    now: at,
    profile: { name: "Alice", bio: "Writes", kicker: "Essays", lang: "en" },
    theme: { homeTemplate: template },
    works: works.map(({ id, kind, title, summary, at: publishedAt }) => ({
      workRef: `work:${id}`,
      workKind: kind,
      explicitSlug: id,
      publishedAt,
      updatedAt: publishedAt,
      soleOwnerAuthor: true,
      editions: [
        {
          lang: "en",
          isDefault: true,
          cid: id,
          title,
          about: summary,
          publishedAt,
          updatedAt: publishedAt,
          credits: [],
          manuscript: manuscript(title),
        },
      ],
    })),
    events: events.map(({ id, recap, summary, ...rest }) => ({
      ...rest,
      ref: id,
      slug: id,
      path: `/events/${id}`,
      ...(summary ? { about: summary } : {}),
      ...(recap ? { recapSlug: "talk-recap" } : {}),
    })),
  });
  const main = (html: string) => /<main>[\s\S]*<\/main>/.exec(html)?.[0];
  const published = main(new TextDecoder().decode(site.files.get("/index.html")?.bytes));
  expect(published).toContain("Next &amp; last");
  const preview = renderLiveHome(template, {
    profile: { name: "Alice", tagline: "Writes", kicker: "Essays" },
    events,
    works,
    now: at,
  });
  expect(main(preview)).toBe(published);
});
