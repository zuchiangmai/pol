import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const kit = join(here, "../assets");
const [op, target, direction = "folio"] = process.argv.slice(2);
const folder = resolve(target || ".");
const valid = (s) => ["folio", "signal"].includes(s);
if (!target || !["init", "build"].includes(op) || !valid(direction)) {
  throw Error("Usage: node scripts/site.mjs init <directory> [folio|signal]  or  node scripts/site.mjs build <directory>");
}

async function start() {
  await mkdir(folder, { recursive: true });
  if ((await readdir(folder)).length) throw Error("Use a new or empty directory. No existing site files were changed.");
  await mkdir(join(folder, "public"));
  if (direction === "folio") await copyFile(join(kit, "street.jpg"), join(folder, "public/street.jpg"), constants.COPYFILE_EXCL);
  await copyFile(join(kit, `${direction}.html`), join(folder, "home.html"), constants.COPYFILE_EXCL);
  const profile =
    direction === "folio"
      ? {
          name: "Rae Finch",
          tagline: "Field notes on the shifting edges of a city.",
          zh: "城市边缘的变迁，记在走过的路上。",
          th: "บันทึกจากขอบเมืองที่เปลี่ยนแปลง",
        }
      : {
          name: "Noa Bell",
          tagline: "Sound studies, listening sessions and scores.",
          zh: "声音研究、聆听活动与曲谱。",
          th: "การศึกษาเสียง การฟัง และโน้ตดนตรี",
        };
  await writeFile(join(folder, "profile.json"), `${JSON.stringify(profile, null, 2)}\n`, { flag: "wx" });
  console.log("Edit profile.json, home.html and public/ in", folder);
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
  const root = [process.env.POL_ROOT, process.cwd(), resolve("pol"), resolve(here, "../../../..")].find(
    (dir) => dir && existsSync(join(dir, "market/garden/src/portfolio-bridge.ts")),
  );
  const baker = root ? join(root, "market/garden/src/static-baker.ts") : join(here, "baker.mjs");
  if (!existsSync(baker)) throw Error("Run from the Pol checkout with the Garden portfolio bridge or set POL_ROOT.");
  const { defaultStudioDraft, bakeStaticSite, validateStaticHtml } = await import(pathToFileURL(baker).href);
  const profile = JSON.parse(await readFile(join(folder, "profile.json"), "utf8"));
  for (const key of ["name", "tagline"])
    if (typeof profile[key] !== "string" || !profile[key].trim()) throw Error(`Provide a creator ${key}`);
  const raw = await readFile(join(folder, "home.html"), "utf8");
  const intro = JSON.stringify([profile.tagline, profile.zh || profile.tagline, profile.th || profile.tagline])
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll("'", "&#39;")
    .replaceAll("{", "&#123;");
  const homeTemplate = raw.replaceAll("data-intro", () => `data-i='${intro}'`);
  const draft = defaultStudioDraft({ name: profile.name, bio: profile.tagline, now: Date.now() });
  const { homeHtml } = bakeStaticSite(
    { ...draft, profile: { ...draft.profile, kicker: profile.kicker || "" }, homeTemplate, articles: [] },
    [],
  );
  if (!homeHtml.includes("garden:portfolio:v1")) throw Error("Add a data-garden-portfolio collection to this home");
  const check = validateStaticHtml(homeTemplate);
  if (check.issues.length) throw Error(`Resolve unsupported references before building\n${check.issues.join("\n")}`);
  const out = join(folder, "dist");
  const preview = join(folder, "preview.html");
  const stamp = "<!-- Garden local preview -->";
  const previous = existsSync(preview) ? await readFile(preview, "utf8") : "";
  if ((previous && !previous.startsWith(stamp)) || (existsSync(out) && !previous.startsWith(stamp)))
    throw Error("Use a fresh project folder. Existing outputs have another owner.");
  const temp = await mkdtemp(join(folder, ".build-"));
  const cover = existsSync(join(folder, "public/cover.jpg"))
    ? '<meta property="og:image" content="./cover.jpg"><meta name="twitter:card" content="summary_large_image">'
    : "";
  const rendered = cover && !homeHtml.includes('property="og:image"') ? homeHtml.replace("</head>", `${cover}</head>`) : homeHtml;
  await writeFile(join(temp, "index.html"), rendered, { flag: "wx" });
  const assets = new Map();
  await publicAssets(join(folder, "public"), temp, assets);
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
  const sources = new Map();
  for (const [path, file] of assets) {
    if (!rendered.includes(path)) continue;
    const payload = await readFile(file, "base64");
    sources.set(path, `data:${types[extname(path).slice(1).toLowerCase()]};base64,${payload}`);
  }
  const sample = rendered.replace(/(\b(?:src|href)\s*=\s*["']|\burl\(\s*["']?)(?:\.\/)?([^"')]+)(?=["')])/gi, (whole, before, path) =>
    sources.has(path) ? before + sources.get(path) : whole,
  );

  if (existsSync(out)) {
    const dir = await mkdtemp(join(folder, ".previous-"));
    await rename(out, join(dir, "dist"));
  }
  await rename(temp, out);
  const observer =
    '<base href="./dist/"><script>window.addEventListener("garden:portfolio",({detail})=>parent.postMessage({type:"preview-language",locale:detail.locale},"*"))</script>';
  const frame = sample.replace(/<head\b[^>]*>/i, (tag) => tag + observer);
  const fixture = (await readFile(join(kit, "preview.html"), "utf8"))
    .replace("__RECORD_PLAYER__", String(raw.includes('class="sleeve"')))
    .replace("__PREVIEW_DOCUMENT__", () => JSON.stringify(frame).replaceAll("<", "\\u003c"));
  await writeFile(preview, `${stamp}\n${fixture}`);
  console.log("Preview", pathToFileURL(preview).href);
  console.log("Garden files", out);
  if (!cover && !homeHtml.includes('property="og:image"')) console.log("Add the creator’s public/cover.jpg before release.");
}
if (op === "init") await start();
else await build();
