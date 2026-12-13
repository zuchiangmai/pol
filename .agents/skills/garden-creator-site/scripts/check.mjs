import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const folder = process.argv[2];
if (!folder) throw Error("Pass the site directory produced by site.mjs");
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
    const state = async (name, count) => {
      await page.locator(`[data-state="${name}"]`).click();
      if (count) await items.nth(count - 1).waitFor();
      else await items.first().waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.querySelector("output").textContent === "");
      await get('header [data-view="articles"]').waitFor({ state: name === "published" ? "visible" : "hidden" });
      assert.equal(await items.count(), count);
      assert.equal(page.url(), `${path}#test`);
      assert((await get("body").evaluate((e) => e.ownerDocument.documentElement.scrollWidth)) <= width + 1, "Overflow on homepage");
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
    await get('header [data-view="events"]').waitFor({ state: "attached" });
    assert.equal(await items.count(), 0);
    await page.evaluate(() => {
      location.hash = "test";
    });
    await state("published", 3);
    assert.equal(
      await get(`${row("last")} [data-action]`).textContent(),
      locale === "en" ? "Read article" : locale === "zh-CN" ? "读文章" : "อ่านบทความ",
    );
    await click(row("last"));
    await reader("article");
    await get(".lb-text").waitFor();
    assert.equal(await get(".lb-text").getAttribute("lang"), locale === "zh-CN" ? "zh-Hans" : "en");
    await click("#reading .loc-trigger");
    await click('#reading [data-lang-index="1"]');
    await get('.lb-text[lang="zh-Hans"]').waitFor();
    await click("#reading .lb-by [data-garden-home]");
    await get("#reading").waitFor({ state: "hidden" });
    assert.equal(await get("html").getAttribute("lang"), "zh-Hans");
    await click(row("last"));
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
    await state("past", 1);
    await click(row("last"));
    await reader("event");
    assert.equal(await get("#lb-signup").isVisible(), false);
    await state("published", 3);
    await reader("article");
    await get(".lb-text").waitFor();
    await click("#reading .lb-owner");
    await click('header [data-view="events"]');
    await reader("events");
    await click('#reading [data-open="event/last"]');
    await get(".lb-text").waitFor();
    await page.keyboard.press("Escape");
    await reader("events");
    await click("#reading .lb-owner");
    assert.equal(await get("body").evaluate((e) => e.ownerDocument.defaultView.scrollY), 0);
    assert.equal(await get("html").getAttribute("lang"), "zh-Hans");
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
