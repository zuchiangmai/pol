import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function captureCover(htmlFile, coverFile, root) {
  const candidates = [process.env.PLAYWRIGHT_MODULE, root, process.cwd(), resolve("pol")].filter(Boolean);
  let pw;
  for (const dir of candidates) {
    try {
      if (dir === process.env.PLAYWRIGHT_MODULE) {
        pw = createRequire(import.meta.url)(dir);
        break;
      }
      const pkg = join(dir, "package.json");
      if (existsSync(pkg) && existsSync(join(dir, "node_modules/playwright"))) {
        pw = createRequire(pkg)("playwright");
        break;
      }
      if (existsSync(pkg) && existsSync(join(dir, "node_modules/playwright-core"))) {
        pw = createRequire(pkg)("playwright-core");
        break;
      }
    } catch {}
  }
  if (!pw?.chromium) return false;
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await pw.chromium
    .launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
    .catch(() => pw.chromium.launch({ headless: true }))
    .catch(() => undefined);
  if (!browser) return false;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(pathToFileURL(htmlFile).href, { waitUntil: "load" });
    await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
    await page.waitForTimeout(800);
    await page.screenshot({ path: coverFile, type: "jpeg", quality: 88 });
    await ctx.close();
    return existsSync(coverFile);
  } catch {
    return false;
  } finally {
    await browser.close();
  }
}

const here = dirname(fileURLToPath(import.meta.url));
const kit = join(here, "../assets");
const [op, target, ...extra] = process.argv.slice(2);
if (!target || extra.length || !["init", "build"].includes(op)) {
  throw Error("Usage: node scripts/site.mjs init <directory>  or  node scripts/site.mjs build <directory>");
}
const folder = resolve(target);

const STARTER_POST_TEMPLATE = `<!doctype html>
<html lang="{{post.lang}}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{post.title}} · {{profile.name}}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.75 Georgia, serif; color: #1f1d1a; background: #faf8f4; }
    main { max-width: 720px; margin: 0 auto; padding: 40px 24px 80px; }
    .bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
    .back { color: inherit; text-decoration: none; font: 14px/1.4 system-ui, sans-serif; }
    .meta { display: flex; flex-wrap: wrap; gap: 8px 12px; font: 13px/1.4 system-ui, sans-serif; opacity: 0.72; }
    h1 { margin: 10px 0 12px; font-size: clamp(28px, 4.5vw, 40px); line-height: 1.2; }
    .sub { margin: 0 0 18px; opacity: 0.8; }
    .prose img { max-width: 100%; height: auto; }
  </style>
</head>
<body class="{{post.postClass}}">
  <main>
    <header class="bar"><a class="back" href="{{&site.homeHref}}">← {{profile.name}}</a><span data-locale></span></header>
    <article>
      <header>
        <div class="meta">
          <span data-word>{{post.typeLabel}}</span>
          {{#post.date}}<time data-date datetime="{{post.publishedIso}}">{{post.date}}</time>{{/post.date}}
          {{#post.publicTags}}<a href="{{&href}}">{{name}}</a>{{/post.publicTags}}
        </div>
        <h1>{{post.title}}</h1>
        {{#post.hasSubtitle}}<p class="sub">{{post.subtitle}}</p>{{/post.hasSubtitle}}
        {{#post.bylineText}}<p class="meta">{{post.bylineText}}</p>{{/post.bylineText}}
      </header>
      <div class="prose">{{{post.bodyHtml}}}</div>
      {{#post.hasEvent}}<p class="meta"><a href="{{&post.eventHref}}">{{post.eventTitle}}</a></p>{{/post.hasEvent}}
      {{#post.series}}
      <nav aria-label="Series navigation">
        <a href="{{&setHref}}">{{setTitle}}</a>
        {{#hasPrev}} · <a href="{{&prevHref}}">← {{prevTitle}}</a>{{/hasPrev}}
        {{#hasNext}} · <a href="{{&nextHref}}">{{nextTitle}} →</a>{{/hasNext}}
      </nav>
      {{/post.series}}
    </article>
  </main>
</body>
</html>
`;

const STARTER_PAGE_TEMPLATE = `<!doctype html>
<html lang="{{page.lang}}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{page.title}} · {{profile.name}}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.75 Georgia, serif; color: #1f1d1a; background: #faf8f4; }
    main { max-width: 720px; margin: 0 auto; padding: 40px 24px 80px; }
    .bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
    .back { color: inherit; text-decoration: none; font: 14px/1.4 system-ui, sans-serif; }
    h1 { margin: 0 0 12px; font-size: clamp(28px, 4.5vw, 40px); line-height: 1.2; }
    .sub { margin: 0 0 20px; opacity: 0.8; }
    .prose img { max-width: 100%; height: auto; }
  </style>
</head>
<body class="{{page.postClass}}">
  <main>
    <header class="bar"><a class="back" href="{{&site.homeHref}}">← {{profile.name}}</a><span data-locale></span></header>
    <article>
      <header>
        <h1>{{page.title}}</h1>
        {{#page.hasSummary}}<p class="sub">{{page.summary}}</p>{{/page.hasSummary}}
      </header>
      <div class="prose">{{{page.bodyHtml}}}</div>
    </article>
  </main>
</body>
</html>
`;

const STARTER_TAG_TEMPLATE = `<!doctype html>
<html lang="{{site.lang}}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{collection.title}} · {{profile.name}}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.7 Georgia, serif; color: #1f1d1a; background: #faf8f4; }
    main { max-width: 720px; margin: 0 auto; padding: 40px 24px 80px; }
    .bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
    .back { color: inherit; text-decoration: none; font: 14px/1.4 system-ui, sans-serif; }
    .meta { font: 13px/1.4 system-ui, sans-serif; opacity: 0.72; }
    .list { display: grid; gap: 16px; margin-top: 24px; }
    .item { display: block; color: inherit; text-decoration: none; padding: 16px; border: 1px solid rgba(31,29,26,0.14); border-radius: 8px; }
  </style>
</head>
<body>
  <main>
    <header class="bar"><a class="back" href="{{&site.homeHref}}">← {{profile.name}}</a><span data-locale></span></header>
    <header>
      <p class="meta">{{collection.kicker}}{{#collection.countLabel}} · {{collection.countLabel}}{{/collection.countLabel}}</p>
      <h1>{{collection.title}}</h1>
      {{#collection.hasDescription}}<p>{{collection.description}}</p>{{/collection.hasDescription}}
    </header>
    <div class="list">
      {{#collection.posts}}
      <a class="item {{postClass}}" href="{{&href}}">
        <div class="meta"><span data-word>{{typeLabel}}</span>{{#date}} · <time data-date datetime="{{publishedIso}}">{{date}}</time>{{/date}}</div>
        <h2>{{title}}</h2>
        {{#summary}}<p>{{summary}}</p>{{/summary}}
      </a>
      {{/collection.posts}}
    </div>
    {{#pagination.hasNavigation}}
    <nav aria-label="Pagination">
      {{#pagination.prevHref}}<a href="{{&pagination.prevHref}}">← Newer</a>{{/pagination.prevHref}}
      <span>Page {{pagination.page}} of {{pagination.totalPages}}</span>
      {{#pagination.nextHref}}<a href="{{&pagination.nextHref}}">Older →</a>{{/pagination.nextHref}}
    </nav>
    {{/pagination.hasNavigation}}
  </main>
</body>
</html>
`;

async function start() {
  await mkdir(folder, { recursive: true });
  if ((await readdir(folder)).length) throw Error("Use a new or empty directory. No existing site files were changed.");
  await mkdir(join(folder, "public"));
  await writeFile(join(folder, "home.html"), "", { flag: "wx" });
  await writeFile(join(folder, "post.html"), STARTER_POST_TEMPLATE, { flag: "wx" });
  await writeFile(join(folder, "page.html"), STARTER_PAGE_TEMPLATE, { flag: "wx" });
  await writeFile(join(folder, "tag.html"), STARTER_TAG_TEMPLATE, { flag: "wx" });
  const profile = { name: "", tagline: "", zh: "", th: "" };
  await writeFile(join(folder, "profile.json"), `${JSON.stringify(profile, null, 2)}\n`, { flag: "wx" });
  console.log("Edit profile.json, home.html, post.html, page.html, tag.html and public/ in", folder);
}

async function publicAssets(src, dest, assets, path = "") {
  for (const file of await readdir(src, { withFileTypes: true })) {
    if (file.name.startsWith(".")) continue;
    const next = join(src, file.name),
      output = join(dest, file.name);
    if (file.isSymbolicLink()) throw Error("Public files may not be symbolic links");
    if (file.isDirectory()) {
      await mkdir(output);
      await publicAssets(next, output, assets, `${path + file.name}/`);
    } else {
      if (
        ![".jpg", ".jpeg", ".png", ".woff2", ".webp", ".avif", ".svg", ".gif", ".ico", ".css", ".js"].includes(
          extname(file.name).toLowerCase(),
        )
      )
        throw Error(`Unrecognized public asset ${file.name}`);
      await copyFile(next, output, constants.COPYFILE_EXCL);
      assets.set(path + file.name, output);
    }
  }
}

async function build() {
  const bundled = existsSync(join(here, "live.mjs"));
  const root = bundled
    ? undefined
    : [process.env.POL_ROOT, process.cwd(), resolve("pol"), resolve(here, "../../../..")].find(
        (dir) => dir && existsSync(join(dir, "market/garden/src/static-baker.ts")),
      );
  const baker = root ? join(root, "market/garden/src/static-baker.ts") : join(here, "baker.mjs");
  const live = root ? join(root, "market/garden/src/live-template.ts") : join(here, "live.mjs");
  if (!existsSync(baker)) throw Error("Run from the Pol checkout with the Garden static baker or set POL_ROOT.");
  const { defaultStudioDraft, validateStaticHtml, studioFrom } = await import(pathToFileURL(baker).href);
  const { bakeTemplate, hasRetiredBlock, renderLiveHome, renderSampleHome } = await import(pathToFileURL(live).href);
  const profile = JSON.parse(await readFile(join(folder, "profile.json"), "utf8"));
  for (const key of ["name", "tagline"])
    if (typeof profile[key] !== "string" || !profile[key].trim()) throw Error(`Provide a creator ${key}`);
  const raw = await readFile(join(folder, "home.html"), "utf8");
  if (!raw.trim()) throw Error("Write the creator’s original home.html before building.");
  const intro = JSON.stringify([profile.tagline, profile.zh || profile.tagline, profile.th || profile.tagline])
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll("'", "&#39;")
    .replaceAll("{", "&#123;");
  const homeTemplate = raw.replaceAll("data-intro", () => `data-i='${intro}'`);
  const draft = defaultStudioDraft({ name: profile.name, bio: profile.tagline, now: 0 });
  let links = [];
  if (profile.links !== undefined) {
    if (!Array.isArray(profile.links)) throw Error("Expected a list of approved contact links.");
    const clean = studioFrom({ ...draft, links: profile.links })?.links;
    if (!clean || clean.length !== profile.links.length || clean.some(({ url }) => !/^(?:mailto:|https:\/\/)/i.test(url))) {
      throw Error("Check each public contact label and destination. Use an email address or HTTPS.");
    }
    if (clean.length && !/\{\{\s*#links\s*\}\}/.test(homeTemplate)) {
      throw Error("Render the selected contact links in the home template.");
    }
    links = clean.map(({ label, url }) => {
      const email = url.startsWith("mailto:") ? url.slice(7) : "";
      return { label, url, href: url, email, showEmail: email !== "" && label.toLowerCase() !== email.toLowerCase() };
    });
  }
  const contacts = { links, hasLinks: links.length > 0 };
  const owner = { name: profile.name, tagline: profile.tagline, bio: profile.tagline, kicker: profile.kicker || "", ...contacts };
  const language = await readFile(join(kit, "language.html"), "utf8");
  const part = (tag) => language.slice(language.indexOf(`<${tag}>`), language.indexOf(`</${tag}>`) + tag.length + 3);
  const [style, script] = [part("style"), part("script")];
  const control = language.replace(style, "").replace(script, "").trim();
  /** Settles the owner's own words and adds the shared language control. The live lists stay for the city to fill in. */
  const page = (name, source) => {
    if (hasRetiredBlock(source))
      throw Error(
        `${name} uses data-garden-portfolio. The city no longer fills those blocks in, so visitors would see nothing. List events with {{#hasEvents}}{{#events}}…{{/events}}{{/hasEvents}} and works with {{#hasArticles}}{{#articles}}…{{/articles}}{{/hasArticles}}.`,
      );
    const html = source.replace(/(<span\b[^>]*\bdata-locale\b[^>]*>)\s*<\/span>/i, (_, open) => `${open}${control}</span>`);
    const wired =
      html === source ? html : html.replace(/<\/head>/i, () => `${style}</head>`).replace(/<\/body>/i, () => `${script}</body>`);
    const { cleanHtml, issues } = validateStaticHtml(bakeTemplate(wired, { profile: owner, ...contacts }));
    if (issues.length) throw Error(`Resolve unsupported references in ${name}\n${issues.join("\n")}`);
    return cleanHtml;
  };
  const templates = new Map([["home.html", page("home.html", homeTemplate)]]);
  for (const name of ["post.html", "page.html", "tag.html"]) {
    const file = join(folder, name);
    const content = existsSync(file) ? await readFile(file, "utf8") : "";
    if (!content.trim()) throw Error(`Write ${name} in the same visual system as home.html before building.`);
    templates.set(name, page(name, content));
  }
  const out = join(folder, "dist");
  const preview = join(folder, "preview.html");
  const stamp = "<!-- Garden local preview -->";
  const previous = existsSync(preview) ? await readFile(preview, "utf8") : "";
  if ((previous && !previous.startsWith(stamp)) || (existsSync(out) && !previous.startsWith(stamp)))
    throw Error("Use a fresh project folder. Existing outputs have another owner.");
  const temp = await mkdtemp(join(folder, ".build-"));
  const assets = new Map();
  await publicAssets(join(folder, "public"), temp, assets);
  const coverTag =
    '<meta property="og:image" content="./cover.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="./cover.jpg">';
  const home = templates.get("home.html");
  const ownCover = home.includes('property="og:image"');
  let hasCover = existsSync(join(folder, "public/cover.jpg"));
  const indexFile = join(temp, "index.html");
  // A city that does not read templates yet shows this page. It has no events or works.
  const plain = renderLiveHome(home, { profile: owner, events: [], works: [], now: 0 });
  if (!hasCover && !ownCover) {
    await writeFile(indexFile, plain, { flag: "wx" });
    const autoCover = join(temp, "cover.jpg");
    if (await captureCover(indexFile, autoCover, root)) {
      hasCover = true;
      assets.set("cover.jpg", autoCover);
    }
  }
  const covered = (html) => (hasCover && !ownCover ? html.replace("</head>", `${coverTag}</head>`) : html);
  await writeFile(indexFile, covered(plain));
  templates.set("home.html", covered(home));
  for (const [name, content] of templates) await writeFile(join(temp, name), content);
  const types = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    avif: "image/avif",
    svg: "image/svg+xml",
    gif: "image/gif",
    ico: "image/x-icon",
    woff2: "font/woff2",
    css: "text/css",
    js: "text/javascript",
  };
  const sources = {};
  for (const [path, file] of assets) {
    if (home.includes(path)) sources[path] = `data:${types[extname(path).slice(1).toLowerCase()]};base64,${await readFile(file, "base64")}`;
  }
  const now = Date.now();
  const many = Array.from({ length: 20 }, (_, i) => ({
    id: `sample-${i}`,
    title: `Sample event ${i + 1}`,
    start: now + (3 - i) * 86_400_000,
  }));
  const views = {
    sample: renderSampleHome(home, owner, now),
    empty: plain,
    many: renderLiveHome(home, { profile: owner, events: many, works: [], now }),
  };

  if (existsSync(out)) {
    const dir = await mkdtemp(join(folder, ".previous-"));
    await rename(out, join(dir, "dist"));
  }
  await rename(temp, out);
  const data = JSON.stringify({ views, sources }).replaceAll("<", "\\u003c");
  const fixture = (await readFile(join(kit, "preview.html"), "utf8")).replace("__PREVIEW__", () => data);
  await writeFile(preview, `${stamp}\n${fixture}`);
  console.log("Preview", pathToFileURL(preview).href);
  console.log("Garden files", out);
  if (!hasCover && !ownCover) console.log("Add the creator’s public/cover.jpg before release.");
}
if (op === "init") await start();
else await build();
