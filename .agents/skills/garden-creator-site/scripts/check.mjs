import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const folder = process.argv[2];
if (!folder) throw Error("Pass the site directory produced by site.mjs");
const dist = (name) => readFileSync(resolve(folder, "dist", name), "utf8");
const profile = JSON.parse(readFileSync(resolve(folder, "profile.json"), "utf8"));
const standardEvents = /data-garden-portfolio\s*=\s*["']?events\b/.test(dist("index.html"));
const requireAtProject = createRequire(resolve("package.json"));
const { chromium } = requireAtProject(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const path = pathToFileURL(resolve(folder, "preview.html")).href;
try {
  for (const [width, locale] of [
    [1280, "en"],
    [390, "zh-CN"],
    [320, "th-TH"],
  ]) {
    const phone = width < 500;
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      locale,
      hasTouch: phone,
      isMobile: phone,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(24000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("popup", () => errors.push("Unexpected window"));
    await page.route(/^https?:/, (r) => {
      errors.push("External network request while testing");
      return r.abort();
    });
    await page.goto(path);
    const frame = page.frameLocator("iframe");
    const get = (q) => frame.locator(q).first();
    const click = async (q) => (phone ? await get(q).tap() : await get(q).click());
    const noOverflow = async () =>
      assert((await get("body").evaluate((e) => e.ownerDocument.documentElement.scrollWidth)) <= width + 1, "Overflow on homepage");
    const contacts = async () => {
      for (const link of profile.links ?? []) {
        const url = link.url.trim();
        const destination = !url.includes(":") && url.includes("@") ? "mailto:" + url : url;
        const linked = await frame
          .locator("a[href]:visible")
          .evaluateAll((anchors, href) => anchors.some((a) => a.href === new URL(href).href), destination);
        assert(linked, "Check the visible destination for " + link.label);
      }
    };
    if (!standardEvents) {
      await get("body").waitFor();
      await get("body").evaluate(async ({ ownerDocument: doc }) => {
        if (doc.readyState !== "complete") await new Promise((done) => doc.defaultView.addEventListener("load", done, { once: true }));
        await doc.fonts.ready;
      });
      await noOverflow();
      await contacts();
      for (const name of ["home.html", "post.html", "page.html", "tag.html"]) assert(dist(name).trim(), `Empty dist/${name}`);
      assert.deepEqual(errors, []);
      console.log("PASS", width, locale, "four-file site");
      await page.close();
      continue;
    }
    const home = "header [data-garden-home]";
    const brand = (q) =>
      get(q).evaluate((e) => {
        const style = getComputedStyle(e);
        const icon = e.querySelector("img,svg");
        return [
          e.textContent.trim(),
          style.fontFamily,
          style.fontSize,
          style.fontWeight,
          style.letterSpacing,
          icon?.localName,
          Math.round(icon?.getBoundingClientRect().width || 0),
          Math.round(icon?.getBoundingClientRect().height || 0),
        ];
      });
    const items = frame.locator('[data-garden-portfolio="events"] [data-output] [data-open]');
    const section = get('[data-garden-portfolio="events"]:not(button)');
    const limit = await section.getAttribute("data-limit");
    const number = Number(limit);
    const capacity = limit === "all" ? Infinity : Number.isSafeInteger(number) && number > 0 ? number : 3;
    const state = async (name, total) => {
      const count = Math.min(total, capacity);
      await page.locator(`[data-state="${name}"]`).click();
      if (count) await items.nth(count - 1).waitFor();
      else await items.first().waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.querySelector("output").textContent === "");
      await get('header [data-view="articles"]').waitFor({ state: name === "published" ? "visible" : "hidden" });
      assert.equal(await items.count(), count);
      assert.equal(page.url(), `${path}#test`);
      await noOverflow();
    };
    const row = (id) => `[data-output] [data-open="event/${id}"]`;
    const reader = async (kind) => {
      await get(`#reading[data-page="${kind}"]`).waitFor();
      assert.deepEqual(await brand(".lb-owner"), await brand(home), "Use the same author identity");
      assert(await get("#reading").evaluate((e) => e.scrollWidth <= e.clientWidth + 1), "Overflow in reader");
      assert.equal(await frame.locator("#reading .loc-trigger").count(), 1);
      assert.equal(await frame.locator("#reading [data-edition],#reading .lb-choice").count(), 0);
    };
    await get(home).waitFor();
    await contacts();
    await get('header [data-view="events"]').waitFor({ state: "attached" });
    assert.equal(await items.count(), 0);
    await page.evaluate(() => {
      location.hash = "test";
    });
    const publishedRow = async () => {
      if (capacity > 1) return row("last");
      await click('header [data-view="events"]');
      await reader("events");
      return '#reading [data-open="event/last"]';
    };
    await state("published", 3);
    const past = await publishedRow();
    assert.equal(
      await get(`${past} ${capacity === 1 ? ".lb-act" : "[data-action]"}`).textContent(),
      locale === "en" ? "Read article" : locale === "zh-CN" ? "读文章" : "อ่านบทความ",
    );
    await click(past);
    await reader("article");
    await get(".lb-text").waitFor();
    assert.equal(await get(".lb-text").getAttribute("lang"), locale === "zh-CN" ? "zh-Hans" : "en");
    await click("#reading .loc-trigger");
    await click('#reading [data-lang-index="1"]');
    await get('.lb-text[lang="zh-Hans"]').waitFor();
    await click("#reading .lb-by [data-garden-home]");
    await get("#reading").waitFor({ state: "hidden" });
    assert.equal(await get("html").getAttribute("lang"), "zh-Hans");
    await click(await publishedRow());
    await get('.lb-text[lang="zh-Hans"]').waitFor();
    await state("withdrawn", 3);
    await get("#reading").waitFor({ state: "hidden" });
    await state("empty", 0);
    await state("future", 1);
    await click(row("next"));
    await reader("event");
    assert.equal(await page.locator("output").textContent(), "");
    await click("#lb-signup");
    await page.getByText("Test only · No booking made").waitFor();
    await click("#reading .lb-owner");
    await state("live", 1);
    if (capacity >= 1) assert.equal(await get(row("now")).getAttribute("data-state"), "live");
    await click(row("now"));
    await reader("event");
    assert.equal(await page.locator("output").textContent(), "");
    await click("#lb-signup");
    await page.getByText("Test only · No booking made").waitFor();
    await click("#reading .lb-owner");
    await state("past", 1);
    await click(row("last"));
    await reader("event");
    assert.equal(await get("#lb-signup").isVisible(), false);
    await state("published", 3);
    await reader("article");
    await get(".lb-text").waitFor();
    await click("#reading .lb-owner");
    await state("editorial", 3);
    if (await get('header [data-view="articles"]').count()) {
      assert.equal(await get('header [data-view="articles"]').isVisible(), false);
    }
    await click(await publishedRow());
    await reader("article");
    await get('#reading .lb-by [data-role="speaker"]').waitFor();
    await get('#reading .lb-by [data-role="editor"]').waitFor();
    await get("#reading .lb-source").waitFor();
    await click("#reading .lb-by [data-garden-home]");
    await get("#reading").waitFor({ state: "hidden" });
    await state("published", 3);
    await click('header [data-view="events"]');
    await reader("events");
    await click('#reading [data-open="event/last"]');
    await get(".lb-text").waitFor();
    await page.keyboard.press("Escape");
    await reader("events");
    await click("#reading .lb-owner");
    assert.equal(await get("body").evaluate((e) => e.ownerDocument.defaultView.scrollY), 0);
    assert.equal(await get("html").getAttribute("lang"), "zh-Hans");
    for (const [name, count] of [
      ["twenty", 20],
      ["hundred", 100],
    ]) {
      await page.locator(`[data-state="${name}"]`).click();
      const size = Math.min(count, capacity);
      const more = section.locator("button[data-calendar], button[data-view=events]").first();
      if (size < count) {
        await more.waitFor();
        if ((await more.getAttribute("data-garden-more")) !== null) {
          await more.filter({ hasText: String(count) }).waitFor();
        }
        await more.click();
      } else {
        await items.nth(count - 1).waitFor();
        await click('header [data-view="events"]');
      }
      assert.equal(await section.locator("[data-output] [data-open]:visible").count(), size);
      await reader("events");
      const entries = frame.locator("#reading .lb-row[data-open]");
      assert.equal(await entries.count(), count);
      await entries.last().click();
      await reader("event");
      await page.keyboard.press("Escape");
      await reader("events");
      assert(await entries.last().evaluate((button) => button === button.ownerDocument.activeElement), "Restore focus to the chosen event");
      await click("#reading .lb-owner");
    }
    await state("empty", 0);
    assert.equal(await frame.locator("[data-garden-more]").count(), 0);
    await page.evaluate(() => {
      location.hash = "";
    });
    await items.first().waitFor({ state: "hidden" });
    assert.equal(await items.count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS", width, locale);
    await page.close();
  }
} finally {
  await browser.close();
}
