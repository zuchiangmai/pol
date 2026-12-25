import { cleanManuscript } from "@pol/app-kit";
import { compilePersonalStaticSite } from "@pol/app-kit/garden-compiler";
import { expect, test } from "vitest";
import { hasRetiredBlock } from "../src/live-template.ts";
import type { StudioDraft } from "../src/model.ts";
import {
  bakeStaticSite,
  defaultStudioDraft,
  FOUNDATION_STYLES,
  inspectStudioPublicationSupport,
  parseStudioAiResponse,
  studioFrom,
  upgradeStudioWithArticlesSection,
} from "../src/static-baker.ts";

const now = Date.UTC(2027, 0, 10);
const draft = (changes: Partial<StudioDraft> = {}): StudioDraft => ({
  ...defaultStudioDraft({ name: "Alice", bio: "Field notes", now: 1 }),
  ...changes,
});
const block = (collection: string, open: string) =>
  `<section class="mine" data-garden-portfolio="${collection}" data-limit="3" hidden><h2 data-collection-title></h2><div data-output></div><template><li><${open} class="row" data-open><time data-date></time><b data-title></b><i data-summary></i><span data-action></span></${open}></li></template></section>`;
const retired = `<!doctype html><html><head><title>Alice</title><style>[data-garden-portfolio="events"] [data-open]{display:grid}</style></head><body><header><button data-garden-portfolio="articles" hidden></button></header><main><h1>Alice</h1>${block("events", "button")}${block("articles", "a")}</main><script>document.querySelector('[data-open] data-garden-portfolio')</script></body></html>`;

async function published(studio: StudioDraft, later: boolean): Promise<string> {
  const { files } = bakeStaticSite(studio, []);
  const homeTemplate = new TextDecoder().decode(files.find(({ path }) => path === "/home.html")?.bytes);
  const event = { ref: "walk", slug: "walk", path: "/events/walk", title: "Added walk", start: now + 1, end: now + 2, place: "River" };
  const edition = { lang: "en", isDefault: true, cid: "essay", title: "Added essay", about: "On paths", publishedAt: now, updatedAt: now };
  const site = await compilePersonalStaticSite({
    handle: "alice",
    did: "did:zu:alice",
    siteOrigin: "https://example.com",
    now,
    profile: { name: "Alice" },
    theme: { homeTemplate },
    events: later ? [event] : [],
    works: later
      ? [
          {
            workRef: "work:essay",
            workKind: "article",
            explicitSlug: "essay",
            publishedAt: now,
            updatedAt: now,
            soleOwnerAuthor: true,
            editions: [
              {
                ...edition,
                credits: [],
                manuscript: cleanManuscript({
                  title: "Added essay",
                  sections: [{ slide: 0, t: 0, title: "", paragraphs: [{ t: 0, text: "Text" }] }],
                }),
              },
            ],
          },
        ]
      : [],
  });
  const html = new TextDecoder().decode(site.files.get("/index.html")?.bytes);
  return /<body[\s\S]*<\/body>/.exec(html)?.[0] ?? "";
}

test("events and articles added after publishing show on the homepage of every Studio site", async () => {
  const ai = parseStudioAiResponse(
    JSON.stringify({ homeTemplate: "<!doctype html><html><head></head><body><main><h1>{{profile.name}}</h1></main></body></html>" }),
  );
  if (!ai) throw new Error("Missing generated home");
  const sites: readonly StudioDraft[] = [
    ...FOUNDATION_STYLES.map(({ id, homeTemplate }) => draft({ styleId: id, homeTemplate })),
    draft({ styleId: "ai", homeTemplate: ai.homeTemplate }),
    upgradeStudioWithArticlesSection(draft({ externalHtml: retired })),
  ];
  for (const site of sites) {
    const before = await published(site, false);
    const after = await published(site, true);
    expect(before).toContain("Alice");
    expect(before).not.toMatch(/Added|\{\{/);
    expect(after).toContain("Added walk");
    expect(after).toContain("Added essay");
    expect(after).toMatch(/href="(?:\/|&#x2F;)events(?:\/|&#x2F;)walk"/);
    expect(after).toMatch(/href="(?:\/|&#x2F;)@alice(?:\/|&#x2F;)essay"/);
    expect(after).not.toContain("{{");
  }
});

test("a saved draft in a built-in or generated style loses the retired lists when it opens", () => {
  const generated = studioFrom(JSON.parse(JSON.stringify(draft({ styleId: "ai", homeTemplate: retired }))));
  const letter = FOUNDATION_STYLES.find(({ id }) => id === "letter")?.homeTemplate;
  const builtIn = studioFrom(JSON.parse(JSON.stringify(draft({ styleId: "letter", homeTemplate: retired }))));
  expect(builtIn?.homeTemplate).toBe(letter);
  for (const studio of [generated, builtIn]) {
    expect(hasRetiredBlock(studio?.homeTemplate ?? "")).toBe(false);
    expect(studio?.homeTemplate.match(/\{\{#events\}\}/g)).toHaveLength(1);
    expect(studio?.homeTemplate.match(/\{\{#articles\}\}/g)).toHaveLength(1);
  }
  expect(generated?.homeTemplate).toContain('<section class="mine" data-live-list="events">');
  expect(generated?.homeTemplate).toContain('[data-live-list="events"] [data-open]{display:grid}');
});

test("a page someone brought keeps its retired lists until they update them, and its own design after", async () => {
  const source = draft({ externalHtml: retired, textOverrides: { "txt-h1-1": "Alice at work" } });
  expect(studioFrom(JSON.parse(JSON.stringify(source)))?.externalHtml).toBe(retired);
  expect(inspectStudioPublicationSupport(source).status).toBe("custom-unconnected");
  const updated = upgradeStudioWithArticlesSection(source);
  expect(source.externalHtml).toBe(retired);
  expect(inspectStudioPublicationSupport(updated).status).toBe("connected");
  expect(updated.externalHtml).toContain('<section class="mine" data-live-list="events">');
  expect(updated.externalHtml).toContain('[data-live-list="events"] [data-open]{display:grid}');
  expect(updated.externalHtml).not.toMatch(/data-limit|<template/);
  const page = await published(updated, true);
  expect(page).toContain("<h1>Alice at work</h1>");
  expect(page.match(/class="row"/g)).toHaveLength(2);
  expect(page).toMatch(/<b[^>]*>Added walk<\/b>/);
  expect(page).toMatch(/<span[^>]*>Register<\/span>/);
});

test("a page that prints braces of its own still reads the same once it gains an articles list", async () => {
  const script = 'const row = "{{" + "name}}"; if (row) { { let a = 1; a; } }';
  const externalHtml = `<!doctype html><html><head><title>Alice</title><script>${script}</script></head><body><main><p title="{{x}}">Write {{name}} here</p></main></body></html>`;
  const page = await published(upgradeStudioWithArticlesSection(draft({ externalHtml })), true);
  expect(page).toContain("Added essay");
  expect(page).not.toContain("Added walk");
  expect(page).toMatch(/Write (?:\{\{|&#123;&#123;)name\}\} here/);
});

test("articles kept inside the site stay first, in the owner's order, and the city's follow", async () => {
  const article = (id: string, title: string, pinned: boolean) => ({
    id,
    slug: id,
    date: "2026-12-01",
    title,
    summary: "",
    html: `<p>${title}</p>`,
    enabled: true,
    pinned,
  });
  const site = draft({ articles: [article("old", "Old note", false), article("kept", "Kept note", true)] });
  const page = await published(site, true);
  const [kept, old, added] = ["Kept note", "Old note", "Added essay"].map((title) => page.indexOf(title));
  expect(kept).toBeGreaterThan(0);
  expect(old).toBeGreaterThan(kept ?? 0);
  expect(added).toBeGreaterThan(old ?? 0);
  expect(page.match(/class="pin"/g)).toHaveLength(1);
  expect(page).toContain('href="/@alice/kept/index.html"');
  expect(await published(site, false)).toContain("Kept note");
});
