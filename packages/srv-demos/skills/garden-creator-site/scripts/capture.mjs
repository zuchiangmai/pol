import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join, posix, relative } from "node:path";
import { validateStaticHtml } from "./files.mjs";

const languages = ["en", "zh", "th"];
const maxImageBytes = 4 * 1024 * 1024 - 4096;

const MIME_BY_EXT = {
  ".avif": "image/avif",
  ".css": "text/css;charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html;charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript;charset=utf-8",
  ".mjs": "text/javascript;charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".ogg": "audio/ogg",
  ".otf": "font/otf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const SYSTEM_CHROMIUM_CANDIDATES = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
];

function transformStaticPageHtml(cleanHtml) {
  if (/<html\b[^>]*\blang\s*=/i.test(cleanHtml)) return cleanHtml;
  if (/<html\b/i.test(cleanHtml)) return cleanHtml.replace(/<html\b/i, '<html lang="en"');
  return `<html lang="en">${cleanHtml}</html>`;
}

function normalizeAssetKey(rawRef, baseDir = "/") {
  if (!rawRef || /^(?:data:|mailto:|tel:|javascript:|#|https?:\/\/|\/\/)/i.test(rawRef)) return null;
  const clean = rawRef.split("#")[0].split("?")[0].trim();
  if (!clean) return null;
  const resolved = clean.startsWith("/") ? posix.normalize(clean) : posix.normalize(posix.join(baseDir, clean));
  return resolved.startsWith("/") ? resolved : `/${resolved}`;
}

function rewriteCssUrls(cssText, baseDir, lookup) {
  return cssText.replace(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/gi, (full, dq, sq, bare) => {
    const ref = dq ?? sq ?? bare ?? "";
    const key = normalizeAssetKey(ref, baseDir);
    const dataUri = key ? lookup.get(key) : undefined;
    return dataUri ? `url("${dataUri}")` : full;
  });
}

function previewDocument(html, assetFiles) {
  const rawByPath = new Map();
  for (const file of assetFiles) {
    const norm = posix.normalize(file.path.startsWith("/") ? file.path : `/${file.path}`);
    rawByPath.set(norm, Buffer.from(file.bytes));
  }

  const dataUriByPath = new Map();
  for (const [norm, buf] of rawByPath.entries()) {
    const ext = extname(norm).toLowerCase();
    if (ext === ".css") continue;
    const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
    dataUriByPath.set(norm, `data:${mime};base64,${buf.toString("base64")}`);
  }
  for (const [norm, buf] of rawByPath.entries()) {
    const ext = extname(norm).toLowerCase();
    if (ext !== ".css") continue;
    const rewrittenCss = rewriteCssUrls(buf.toString("utf8"), posix.dirname(norm), dataUriByPath);
    dataUriByPath.set(norm, `data:${MIME_BY_EXT[".css"]};base64,${Buffer.from(rewrittenCss, "utf8").toString("base64")}`);
  }

  let out = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_full, attrs, css) => {
    return `<style${attrs}>${rewriteCssUrls(css, "/", dataUriByPath)}</style>`;
  });

  out = out.replace(/\b(src|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, attr, dq, sq) => {
    const val = dq ?? sq ?? "";
    const key = normalizeAssetKey(val, "/");
    const dataUri = key ? dataUriByPath.get(key) : undefined;
    if (!dataUri) return full;
    const quote = dq !== undefined ? '"' : "'";
    return `${attr}=${quote}${dataUri}${quote}`;
  });

  out = out.replace(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, dq, sq) => {
    const val = dq ?? sq ?? "";
    let changed = false;
    const parts = val.split(",").map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return trimmed;
      const [urlPart, ...descriptor] = trimmed.split(/\s+/);
      const key = normalizeAssetKey(urlPart, "/");
      const dataUri = key ? dataUriByPath.get(key) : undefined;
      if (!dataUri) return trimmed;
      changed = true;
      return [dataUri, ...descriptor].join(" ");
    });
    if (!changed) return full;
    const quote = dq !== undefined ? '"' : "'";
    return `srcset=${quote}${parts.join(", ")}${quote}`;
  });

  const bridgeScript = `<script data-garden-preview-bridge>
(() => {
  const codes = ["en", "zh", "th"];
  const labels = ["English", "简体中文", "ไทย"];
  const shortLabels = ["EN", "中文", "ไทย"];
  if (!document.documentElement.lang) document.documentElement.lang = "en";
  const applyLang = (idx) => {
    const code = codes[idx] || "en";
    document.documentElement.lang = code;
    for (const el of document.querySelectorAll("[data-i]")) {
      try {
        const arr = JSON.parse(el.getAttribute("data-i") || "[]");
        if (Array.isArray(arr) && typeof arr[idx] === "string") el.textContent = arr[idx];
      } catch {}
    }
    for (const btn of document.querySelectorAll("[data-locale] .loc-trigger")) {
      btn.textContent = shortLabels[idx] || "EN";
    }
  };
  for (const mount of document.querySelectorAll("[data-locale]")) {
    if (mount.querySelector(".loc-trigger")) continue;
    mount.style.position ||= "relative";
    mount.style.display ||= "inline-block";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "loc-trigger";
    trigger.textContent = "EN";
    trigger.style.cssText = "font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:999px;padding:0.2em 0.65em;cursor:pointer;";
    const menu = document.createElement("div");
    menu.className = "loc-menu";
    menu.hidden = true;
    menu.style.cssText = "position:absolute;right:0;top:calc(100% + 4px);z-index:9999;display:flex;flex-direction:column;gap:2px;padding:4px;border-radius:8px;background:#111;color:#fff;min-width:6.5rem;";
    labels.forEach((label, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("data-lang-index", String(index));
      item.textContent = label;
      item.style.cssText = "font:inherit;color:#fff;background:transparent;border:0;text-align:left;padding:4px 8px;cursor:pointer;";
      item.addEventListener("click", () => {
        applyLang(index);
        menu.hidden = true;
      });
      menu.appendChild(item);
    });
    trigger.addEventListener("click", () => {
      menu.hidden = !menu.hidden;
    });
    mount.append(trigger, menu);
  }
})();
</script>`;

  return /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${bridgeScript}</body>`) : `${out}${bridgeScript}`;
}

async function focusSection(frame, focus, index) {
  await frame.evaluate(async () => {
    for (const dialog of document.querySelectorAll("dialog[open]")) {
      const close = dialog.querySelector("[data-close], [data-return]");
      if (close instanceof HTMLElement) close.click();
      if (dialog.open) dialog.close();
    }
    await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
  });
  const locale = frame.locator("header [data-locale]");
  await locale.locator(".loc-trigger").click({ timeout: 2500 });
  await locale.locator(`[data-lang-index="${index}"]`).click({ timeout: 2500 });
  await frame.evaluate(
    async ({ selector, language }) => {
      let matches = document.querySelectorAll(selector);
      if (matches.length !== 1) throw Error(`Expected one ${selector} element, found ${matches.length}.`);
      let target = matches[0];
      await document.fonts.ready;
      if (!target.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        const triggers = document.querySelectorAll("[data-garden-portfolio='events'] [data-open], [data-open]");
        for (const trigger of triggers) {
          if (!(trigger instanceof HTMLElement)) continue;
          trigger.click();
          await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
          matches = document.querySelectorAll(selector);
          if (matches.length === 1 && matches[0].checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
            target = matches[0];
            break;
          }
        }
      } else if (target.matches("[data-open]")) {
        target.scrollIntoView({ block: "center", behavior: "instant" });
        target.click();
        await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
        const opened = document.querySelector("dialog[open], #reading:not([hidden]), [role='dialog']:not([hidden])");
        if (opened instanceof HTMLElement && opened.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
          target = opened;
        }
      }
      if (target.tagName === "DIALOG") {
        target.scrollTop = 0;
        for (const scroller of target.querySelectorAll("[tabindex='0'], .note-scroll")) {
          if (scroller instanceof HTMLElement) scroller.scrollTop = 0;
        }
      } else {
        const initial = target.getBoundingClientRect();
        target.scrollIntoView({ block: initial.height > innerHeight * 0.85 ? "start" : "center", behavior: "instant" });
      }
      await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
      if (document.documentElement.lang.split("-")[0].toLowerCase() !== language) {
        throw Error(`The language menu did not switch to ${language}.`);
      }
      const { left, top, width, height } = target.getBoundingClientRect();
      const visLeft = Math.max(0, left);
      const visTop = Math.max(0, top);
      const visWidth = Math.min(innerWidth, left + width) - visLeft;
      const visHeight = Math.min(innerHeight, top + height) - visTop;
      const hit = visWidth > 0 && visHeight > 0 ? document.elementFromPoint(visLeft + visWidth / 2, visTop + visHeight / 2) : null;
      if (
        !width ||
        !height ||
        visWidth <= 0 ||
        visHeight <= 0 ||
        !target.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        !hit ||
        (!target.contains(hit) && !hit.contains(target))
      ) {
        throw Error(`${selector} is hidden or obscured after scrolling.`);
      }
    },
    { selector: focus, language: languages[index] },
  );
}

async function capture(browser, html, width, height, focus) {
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
    const found = [];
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
      if (!el.getClientRects().length || !el.textContent?.trim()) continue;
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
        if (contrast < minimum) {
          found.push(`${el.matches("[data-intro]") ? "intro" : "language button"} contrast ${contrast.toFixed(2)} below ${minimum}`);
        }
        break;
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) found.push("horizontal overflow");
    if (Array.from(document.images).some((image) => image.getClientRects().length && image.complete && !image.naturalWidth)) {
      found.push("broken image");
    }
    return found;
  });
  if (
    !(await frame.getByText(/\S/).filter({ visible: true }).count()) &&
    !(await frame.locator("img:visible,svg:visible,canvas:visible,video:visible").count())
  ) {
    issues.push("empty page");
  }
  const screenshot = async () => {
    const jpeg = await page.screenshot({ type: "jpeg", quality: 86, animations: "disabled" });
    if (issues.length || errors.size) throw Error(`Check ${width}px Garden preview: ${[...issues, ...errors].join(", ")}.`);
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  };
  const first = await screenshot();
  const details = [];
  if (focus) {
    for (const [index, language] of languages.entries()) {
      try {
        await focusSection(frame, focus, index);
        details.push(await screenshot());
      } catch (error) {
        throw Error(`Check ${width}px Garden focus ${focus} (${language}): ${error.message}`);
      }
    }
  }
  return { first, details };
}

function loadChromium() {
  const req = createRequire(import.meta.url);
  for (const spec of [process.env.PLAYWRIGHT_MODULE, "playwright", "playwright-core"].filter(Boolean)) {
    try {
      return req(spec).chromium;
    } catch {}
  }
  throw Error("Playwright is required to capture Garden screenshots.");
}

async function launchBrowser(chromium) {
  const baseOptions = {
    timeout: 16000,
    env: { PATH: process.env.PATH },
    args: [
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  };
  if (process.env.CHROME_PATH) {
    return chromium.launch({ ...baseOptions, executablePath: process.env.CHROME_PATH });
  }
  try {
    return await chromium.launch(baseOptions);
  } catch (err) {
    const fallbackBin = SYSTEM_CHROMIUM_CANDIDATES.find((candidate) => existsSync(candidate));
    if (!fallbackBin) throw err;
    return chromium.launch({ ...baseOptions, executablePath: fallbackBin });
  }
}

export async function captureGarden(files, focus = "") {
  if (typeof focus !== "string" || (focus && !/^(?:#|\.)[A-Za-z_][A-Za-z0-9_-]{0,79}$/.test(focus))) {
    throw Error("Use one simple #id or .class selector for Garden focus.");
  }
  const home = files.find((file) => file.path === "/index.html");
  if (!home?.bytes.length) throw Error("Missing index.html");
  const { cleanHtml, issues } = validateStaticHtml(new TextDecoder().decode(home.bytes));
  if (issues.length) throw Error(`Fix invalid HTML before taking screenshots: ${issues.join(" ")}`);
  const html = previewDocument(
    transformStaticPageHtml(cleanHtml),
    files.filter((file) => file !== home),
  );
  const chromium = loadChromium();
  const browser = await launchBrowser(chromium);
  let timer;
  try {
    const [desktop, mobile] = await Promise.race([
      Promise.all([capture(browser, html, 1280, 840, focus), capture(browser, html, 390, 844, focus)]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("Garden preview timed out.")), 15000);
      }),
    ]);
    const views = { desktop: desktop.first, mobile: mobile.first };
    if (!focus) return views;
    const details = [...desktop.details, ...mobile.details];
    if (details.reduce((bytes, image) => bytes + image.length, views.desktop.length + views.mobile.length) > maxImageBytes) {
      throw Error("Focused Garden screenshots exceed the review size limit.");
    }
    return { ...views, details };
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

if (import.meta.main) {
  const [site, out, focus] = process.argv.slice(2);
  if (!site || !out) throw Error("Usage: node scripts/capture.mjs <site-directory> <screenshot-directory> [#id|.class]");
  const manifest = execFileSync(process.execPath, [join(import.meta.dirname, "files.mjs"), site], { encoding: "utf8" });
  const { details, ...images } = await captureGarden(
    JSON.parse(manifest).map(({ path }) => ({ path: `/${relative(site, path)}`, bytes: readFileSync(path) })),
    focus,
  );
  mkdirSync(out, { recursive: true });
  if (details) {
    const names = ["desktop", "mobile"].flatMap((view) => languages.map((lang) => `${view}-${lang}`));
    for (const [index, data] of details.entries()) images[names[index]] = data;
  }
  for (const [name, data] of Object.entries(images)) {
    writeFileSync(join(out, `${name}.jpg`), Buffer.from(data.split(",")[1], "base64"));
  }
}
