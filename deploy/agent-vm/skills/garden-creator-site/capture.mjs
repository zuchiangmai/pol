import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { transformStaticPageHtml, validateStaticHtml } from "./scripts/baker.mjs";
import { previewDocument } from "./scripts/preview.mjs";

async function capture(browser, html, width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    offline: true,
    acceptDownloads: false,
    hasTouch: width < 500,
    isMobile: width < 500,
  });
  page.setDefaultTimeout(10000);
  const errors = new Set();
  page.on("pageerror", () => errors.add("script error"));
  await page.route("**/*", (route) => {
    errors.add("external request");
    return route.abort();
  });
  const shell = "https://garden.invalid/";
  await page.route(
    shell,
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{margin:0;border:0}iframe{display:block;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>',
      }),
    { times: 1 },
  );
  await page.goto(shell);
  await page.locator("iframe").evaluate(
    (frame, doc) =>
      new Promise((done) => {
        frame.onload = () => done();
        frame.srcdoc = doc;
      }),
    html,
  );
  const frame = page.frames()[1];
  const issues = await frame.evaluate(async () => {
    if (location.href !== "about:srcdoc") throw Error("Garden preview did not open.");
    await document.fonts.ready;
    await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
    const issues = [];
    const luminance = (rgb) => {
      const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb);
      if (!channels) return;
      const [r, g, b] = channels.slice(1).map((n) => {
        const v = Number(n) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const el of document.querySelectorAll("[data-locale] .loc-trigger, [data-intro]")) {
      if (!el.getClientRects().length || !el.innerText?.trim()) continue;
      const style = getComputedStyle(el);
      const ink = luminance(style.color);
      if (ink === undefined) continue;
      for (let surface = el; surface; surface = surface.parentElement) {
        const fill = getComputedStyle(surface);
        if (fill.backgroundImage !== "none" || fill.mixBlendMode !== "normal" || fill.textShadow !== "none") break;
        if (fill.backgroundColor === "rgba(0, 0, 0, 0)") continue;
        const bg = luminance(fill.backgroundColor);
        if (bg === undefined) break;
        const size = Number.parseFloat(style.fontSize);
        const minimum = size >= 24 || (Number(style.fontWeight) >= 700 && size >= 18.67) ? 3 : 4.5;
        const contrast = (Math.max(ink, bg) + 0.05) / (Math.min(ink, bg) + 0.05);
        if (contrast < minimum)
          issues.push(
            (el.matches("[data-intro]") ? "intro" : "language button") + " contrast " + contrast.toFixed(2) + " below " + minimum,
          );
        break;
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) issues.push("horizontal overflow");
    if (Array.from(document.images).some((image) => image.getClientRects().length && image.complete && !image.naturalWidth))
      issues.push("broken image");
    return issues;
  });
  if (
    !(await frame.getByText(/\S/).filter({ visible: true }).count()) &&
    !(await frame.locator("img:visible,svg:visible,canvas:visible,video:visible").count())
  )
    issues.push("empty page");
  const jpeg = await page.screenshot({ type: "jpeg", quality: 86, animations: "disabled" });
  if (issues.length || errors.size) throw Error(`Check ${width}px Garden preview: ${[...issues, ...errors].join(", ")}.`);
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

export async function captureGarden(files) {
  const home = files.find((file) => file.path === "/index.html");
  if (!home?.bytes.length) throw Error("Missing index.html");
  const { cleanHtml, issues } = validateStaticHtml(new TextDecoder().decode(home.bytes));
  if (issues.length) throw Error("Fix invalid HTML before taking screenshots.");
  const html = previewDocument(
    transformStaticPageHtml(cleanHtml, {}, { preview: false, subpage: false }),
    files.filter((file) => file !== home),
  );
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
  const browser = await chromium.launch({
    timeout: 16000,
    env: { PATH: process.env.PATH },
    args: [
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  let timer;
  try {
    const [desktop, mobile] = await Promise.race([
      Promise.all([capture(browser, html, 1280, 840), capture(browser, html, 390, 844)]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("Garden preview timed out.")), 15000);
      }),
    ]);
    return { desktop, mobile };
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

if (import.meta.main) {
  const [site, out] = process.argv.slice(2);
  if (!site || !out) throw Error("Usage: node capture.mjs <site-directory> <screenshot-directory>");
  const manifest = execFileSync(process.execPath, [join(import.meta.dirname, "files.mjs"), site], { encoding: "utf8" });
  const images = await captureGarden(
    JSON.parse(manifest).map(({ path }) => ({ path: `/${relative(site, path)}`, bytes: readFileSync(path) })),
  );
  mkdirSync(out, { recursive: true });
  for (const [name, data] of Object.entries(images)) writeFileSync(join(out, `${name}.jpg`), Buffer.from(data.split(",")[1], "base64"));
}
