import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const folder = process.argv[2];
if (!folder) throw Error("Pass the site directory produced by site.mjs");
const profile = JSON.parse(readFileSync(resolve(folder, "profile.json"), "utf8"));
const templates = Object.fromEntries(
  ["home.html", "post.html", "page.html", "tag.html"].map((name) => {
    const file = resolve(folder, "dist", name);
    const html = existsSync(file) ? readFileSync(file, "utf8") : "";
    assert(html.trim(), `Empty dist/${name}`);
    assert(!/\sdata-garden-portfolio\b/.test(html), `${name} uses data-garden-portfolio, which the city no longer fills in`);
    assert(/<span\b[^>]*\bdata-locale\b/.test(html), `Add one empty <span data-locale></span> to the header of ${name}`);
    return [name, html];
  }),
);
assert(templates["post.html"].includes("post.bodyHtml"), "post.html never shows the text of a work");
assert(templates["page.html"].includes("page.bodyHtml"), "page.html never shows the text of a page");
assert(/\{\{#\s*collection\.posts\s*\}\}/.test(templates["tag.html"]), "tag.html never lists its works");
const listsEvents = /\{\{#\s*events\s*\}\}/.test(templates["home.html"]);
if (!listsEvents) console.warn("WARNING home.html has no {{#events}} list, so visitors never see this person’s events here.");
if (!/\{\{#\s*(?:articles|posts|recaps)\s*\}\}|\{\{&?\s*site\.articlesHref\s*\}\}/.test(templates["home.html"]))
  console.warn("WARNING home.html neither lists works nor links to {{&site.articlesHref}}.");

const requireAtProject = createRequire(resolve("package.json"));
const { chromium } = requireAtProject(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const path = pathToFileURL(resolve(folder, "preview.html")).href;
const codes = ["en", "zh-Hans", "th"];

async function check(width, locale) {
  const phone = width < 500;
  const page = await browser.newPage({
    viewport: { width, height: 840 },
    locale,
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("popup", () => errors.push("Unexpected window"));
  await page.route(/^https?:/, (r) => {
    errors.push("External network request while testing");
    return r.abort();
  });
  await page.goto(path);
  const frame = page.frameLocator("iframe");
  const press = async (target) => (phone ? await target.tap() : await target.click());
  const samples = frame.getByText(/^Sample (?:workshop|talk|meetup)$/);
  const visible = (total) =>
    samples
      .filter({ visible: true })
      .count()
      .then((count) => assert.equal(count, total));
  const settled = async (view) => {
    await frame.locator("body").evaluate(async ({ ownerDocument: doc }) => {
      if (doc.readyState !== "complete") await new Promise((done) => doc.defaultView.addEventListener("load", done, { once: true }));
      await doc.fonts.ready;
    });
    const { scroll, client, raw } = await frame.locator("body").evaluate(({ ownerDocument: doc }) => ({
      scroll: doc.documentElement.scrollWidth,
      client: doc.documentElement.clientWidth,
      raw: doc.body.innerText.includes("{{"),
    }));
    assert(scroll <= client + 1, `Overflow on the homepage (${view})`);
    assert(!raw, `A template tag is visible on the homepage (${view})`);
  };
  const open = async (view) => {
    await Promise.all([
      page.locator("iframe").evaluate((el) => new Promise((done) => el.addEventListener("load", done, { once: true }))),
      page.locator(`[data-view="${view}"]`).click(),
    ]);
    await settled(view);
  };
  await settled("sample");
  // The browser applies the test language to the first framed page too late, so load it again.
  await open("sample");
  if (listsEvents) await samples.filter({ visible: true }).first().waitFor();
  for (const link of profile.links ?? []) {
    const url = link.url.trim();
    const destination = !url.includes(":") && url.includes("@") ? "mailto:" + url : url;
    const linked = await frame
      .locator("a[href]:visible")
      .evaluateAll((anchors, href) => anchors.some((a) => a.href === new URL(href).href), destination);
    assert(linked, "Check the visible destination for " + link.label);
  }
  const trigger = frame.locator("[data-locale] .loc-trigger");
  assert.equal(await trigger.count(), 1, "Show one language control");
  assert.equal(await frame.locator("html").getAttribute("lang"), codes[locale === "zh-CN" ? 1 : locale === "th-TH" ? 2 : 0]);
  for (const [index, code] of codes.entries()) {
    await press(trigger);
    await press(frame.locator(`[data-lang-index="${index}"]`));
    assert.equal(await frame.locator("html").getAttribute("lang"), code, "The language control did not switch the page");
    await settled(code);
  }
  await open("empty");
  await visible(0);
  await open("many");
  assert.deepEqual(errors, []);
  await page.close();
  return ["PASS", width, locale].join(" ");
}

try {
  for (const line of await Promise.all([check(1280, "en-US"), check(390, "zh-CN"), check(320, "th-TH")])) console.log(line);
} finally {
  await browser.close();
}
