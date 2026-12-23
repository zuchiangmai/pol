// @vitest-environment happy-dom

import { runInNewContext } from "node:vm";
import { compileManuscript } from "@pol/app-kit";
import { compilePersonalStaticSite } from "@pol/app-kit/garden-compiler";
import { afterEach, expect, test, vi } from "vitest";
import { transformStaticPageHtml } from "../src/static-baker.ts";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test.each([
  [":root{--lib-bg:#0b191e;--lib-ink:#e4eee6;--lib-accent:#efb673}", "#0b191e", "#e4eee6", "#efb673"],
  [":root{--lib-bg:black;--lib-ink:yellow}body{--lib-bg:green;--lib-accent:white}", "green", "yellow", "white"],
  ["body{--paper:navy;--ink:white;--tint:red}", "navy", "white", "red"],
  ["", "#faf8f4", "#1f1d1a", "#2f6f55"],
])("compiled legacy static pages respect author theme tokens and fallbacks for %s", async (theme, bg, ink, accent) => {
  const rawHtml = `<!doctype html><html lang="en"><head><style>${theme}body{background:var(--lib-bg,var(--paper,#faf8f4));color:var(--lib-ink,var(--ink,#1f1d18));color:var(--lib-ink,var(--ink,#1f1d1a))}span.acc{color:var(--lib-accent,var(--tint,#2f6f55))}</style></head><body><header data-garden-tools><a data-garden-home href="./">Author</a><span data-locale></span></header><span class="acc">Accent</span><section data-garden-agenda data-garden-portfolio="events" hidden><h2 data-collection-title></h2><div data-output></div></section></body></html>`;
  const compiled = await compilePersonalStaticSite({
    handle: "lin",
    did: "did:web:lin.example",
    siteOrigin: "https://zuchiangmai.com",
    profile: { name: "Lin" },
    theme: { legacyStaticHtml: rawHtml },
  });
  const homeHtml = new TextDecoder().decode(compiled.files.get("/index.html")?.bytes);
  document.documentElement.innerHTML = homeHtml;
  expect(getComputedStyle(document.body).backgroundColor).toBe(bg);
  expect(getComputedStyle(document.body).color).toBe(ink);
  const accEl = document.querySelector("span.acc");
  expect(accEl).not.toBeNull();
  expect(getComputedStyle(accEl as Element).color).toBe(accent);
});

test("transformStaticPageHtml injects Studio inline-edit bridge only in preview mode and strips edit markers in production", () => {
  const src = `<!doctype html><html><head><style>:root{--lib-bg:#0b191e;--lib-font:Georgia;--lib-head:serif}body{background:var(--lib-bg);font-family:var(--lib-font)}h1{font-family:var(--lib-head)}</style></head><body><h1 data-bind="profile.name">Lin</h1><p>Quiet notes</p></body></html>`;
  const preview = transformStaticPageHtml(src, { "txt-p-1": "Edited notes" }, { preview: true, subpage: false });
  expect(preview).toContain('data-garden-studio="1"');
  expect(preview).toContain('contenteditable="plaintext-only"');
  expect(preview).toContain("Edited notes");

  const prod = transformStaticPageHtml(src, { "txt-p-1": "Edited notes" }, { preview: false, subpage: false });
  expect(prod).not.toContain("data-garden-studio");
  expect(prod).not.toContain("contenteditable");
  expect(prod).not.toContain("data-bind");
  expect(prod).toContain("Edited notes");
});

test("compilePersonalStaticSite strips legacy portfolio bridge, populates static anchor cards, links event recaps, and satisfies custom garden:portfolio listeners", async () => {
  const legacyHtml = `<!doctype html>
<html lang="en">
<head>
  <title>Dr. Kim</title>
  <style data-portfolio-style>#reading{position:fixed}</style>
  <style>:root{--lib-bg:#f8f5ec;--lib-ink:#1d2420;--lib-accent:#365446}</style>
</head>
<body>
  <header data-garden-tools>
    <a data-garden-home href="./">Dr. Kim</a>
    <button type="button" hidden data-garden-portfolio="articles"></button>
    <button type="button" hidden data-garden-portfolio="events"></button>
    <span data-locale></span>
  </header>
  <main>
    <h1><span data-i="[&quot;Somatic Practice&quot;,&quot;身心练习&quot;,&quot;โซมาติก&quot;]">Somatic Practice</span></h1>
    <section class="offerings" data-garden-portfolio="events" hidden aria-labelledby="events-label">
      <h2 id="events-label"></h2>
      <div id="dates" data-output></div>
    </section>
  </main>
  <dialog id="reading"></dialog>
  <script>
    window.__receivedLocales = [];
    window.addEventListener("garden:portfolio", ({ detail }) => {
      window.__receivedLocales.push(detail.locale);
      window.__lastPortfolio = detail;
    });
  </script>
  <script data-portfolio-bridge>(()=>{const ch=new MessageChannel();window.parent.postMessage("garden:portfolio:v1","*",[ch.port2]);})();</script>
</body>
</html>`;

  const recapMs = compileManuscript("# Nervous System & Posture\n\nSomatic movement notes from Biohacking Week.");
  const essayMs = compileManuscript("# Breath & Spine\n\nAn original clinical essay.");

  const compiled = await compilePersonalStaticSite({
    handle: "dr-kim",
    did: "did:web:kim.example",
    siteOrigin: "https://zuchiangmai.com",
    profile: { name: "Dr. Kim", bio: "Chiropractor and movement educator." },
    theme: { legacyStaticHtml: legacyHtml },
    events: [
      {
        ref: "did:web:desk~somatic",
        slug: "nervous-system-k146iiva",
        path: "/events/nervous-system-k146iiva",
        title: "Pain, Posture and the Nervous System",
        start: Date.UTC(2026, 2, 10),
        end: Date.UTC(2026, 2, 10, 2),
        place: "4Seas Hall",
        ended: true,
      },
    ],
    works: [
      {
        workRef: "work:recap-1",
        workKind: "recap",
        publishedAt: Date.UTC(2026, 2, 11),
        updatedAt: Date.UTC(2026, 2, 11),
        soleOwnerAuthor: false,
        archiveSlug: "nervous-system-recap1",
        event: {
          title: "Pain, Posture and the Nervous System",
          path: "/events/nervous-system-k146iiva",
          start: Date.UTC(2026, 2, 10),
        },
        editions: [
          {
            lang: "en",
            isDefault: true,
            cid: "bafkreirecap1",
            title: "Nervous System & Posture",
            publishedAt: Date.UTC(2026, 2, 11),
            updatedAt: Date.UTC(2026, 2, 11),
            credits: [{ roleKind: "speaker", roleLabel: "Speaker", name: "Dr. Kim", handle: "dr-kim", entityType: "Person" }],
            manuscript: recapMs,
          },
        ],
      },
      {
        workRef: "work:essay-1",
        workKind: "article",
        publishedAt: Date.UTC(2026, 3, 2),
        updatedAt: Date.UTC(2026, 3, 2),
        soleOwnerAuthor: true,
        editions: [
          {
            lang: "en",
            isDefault: true,
            cid: "bafkreiessay1",
            title: "Breath & Spine",
            about: "An original clinical essay.",
            publishedAt: Date.UTC(2026, 3, 2),
            updatedAt: Date.UTC(2026, 3, 2),
            credits: [{ roleKind: "author", roleLabel: "Author", name: "Dr. Kim", handle: "dr-kim", entityType: "Person" }],
            manuscript: essayMs,
          },
        ],
      },
    ],
  });

  const homeHtml = new TextDecoder().decode(compiled.files.get("/index.html")?.bytes);
  expect(homeHtml).not.toContain("data-portfolio-bridge");
  expect(homeHtml).not.toContain("data-portfolio-style");
  expect(homeHtml).not.toContain("MessageChannel");
  expect(homeHtml).not.toContain('id="reading"');

  const doc = window.document.implementation.createHTMLDocument();
  doc.documentElement.innerHTML = homeHtml;

  const navArticles = doc.querySelector<HTMLAnchorElement>('header a[data-view="articles"]');
  const navEvents = doc.querySelector<HTMLAnchorElement>('header a[data-view="events"]');
  expect(navArticles?.getAttribute("href")).toBe("#garden-articles");
  expect(navEvents?.getAttribute("href")).toBe("#garden-events");

  const eventCards = [...doc.querySelectorAll<HTMLAnchorElement>('[data-garden-portfolio="events"] [data-output] a[data-open]')];
  expect(eventCards).toHaveLength(1);
  expect(eventCards[0]?.getAttribute("href")).toBe("/@dr-kim/nervous-system-posture");

  const articleCards = [...doc.querySelectorAll<HTMLAnchorElement>('[data-garden-portfolio="articles"] [data-output] a[data-open]')];
  expect(articleCards.map((a) => a.getAttribute("href"))).toEqual(["/@dr-kim/breath-spine", "/@dr-kim/nervous-system-posture"]);

  expect(compiled.files.has("/breath-spine/index.html")).toBe(true);
  expect(compiled.files.has("/nervous-system-posture/index.html")).toBe(true);

  const navigated: string[] = [];
  const win = Object.assign(new EventTarget(), {
    __receivedLocales: [] as string[],
    __lastPortfolio: undefined as undefined | { events: unknown[]; articles: unknown[]; open: (id: string) => void },
  });
  for (const scriptEl of doc.querySelectorAll("script:not([type])")) {
    runInNewContext(scriptEl.textContent ?? "", {
      window: win,
      document: doc,
      location: { search: "?garden-lang=zh", assign: (url: string) => navigated.push(url) },
      navigator: { language: "en-US" },
      CustomEvent,
      Event,
    });
  }

  expect(win.__receivedLocales).toEqual(["zh-Hans"]);
  expect(doc.documentElement.lang).toBe("zh-Hans");
  expect(doc.querySelector("h1 span[data-i]")?.textContent).toBe("身心练习");
  expect(doc.querySelector("[data-locale] .loc-trigger")?.textContent).toContain("中文");

  win.__lastPortfolio?.open("event/k146iiva");
  expect(navigated).toEqual(["/@dr-kim/nervous-system-posture"]);
});
