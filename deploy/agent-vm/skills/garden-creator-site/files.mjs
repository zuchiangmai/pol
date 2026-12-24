import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { validateStaticHtml } from "./scripts/baker.mjs";
import { hasRetiredBlock } from "./scripts/live.mjs";

const out = process.argv[2];
const restore = out === "--restore";
if (!restore && (!out || !realpathSync(out).startsWith(`${realpathSync(".")}/`))) throw Error("Pass a site folder under the workspace.");
const root = restore ? mkdtempSync("revision-") : relative(".", out);
const files = [];
let total = 0;

const THEME_FILES = new Set(["index.html", "home.html", "post.html", "page.html", "tag.html"]);
let entry = "index.html";

/** With a home.html template the city never reads index.html. */
function live(names) {
  if (names.includes("home.html")) entry = "home.html";
  return (name) => entry === "index.html" || name !== "index.html";
}

function add(source, name) {
  if (
    !name ||
    name.split("/").some((part) => !part || part.startsWith(".")) ||
    /[\\?#%:\p{Cc}]/u.test(name) ||
    (!THEME_FILES.has(name) && !/\.(?:avif|gif|ico|jpe?g|png|svg|webp|woff2?|ttf|otf|css|m?js|mp4|webm|mp3|ogg|wav)$/i.test(name))
  )
    throw Error(`Unexpected file: ${name}`);
  const path = join(root, name);
  const stat = lstatSync(source);
  if (path.length > 512 || !stat.isFile() || !stat.size || stat.size > 16 * 1024 * 1024) throw Error(`Check path and file size: ${path}`);
  total += stat.size;
  if (total > 24 * 1024 * 1024 || files.length >= 19) throw Error("Keep at most 19 files and 24 MiB.");
  if (restore) {
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(source, path, constants.COPYFILE_EXCL);
  }
  if (name === entry) files.unshift({ path });
  else files.push({ path });
}

if (restore) {
  const manifest = "inputs/Selected-Garden.json";
  if (!lstatSync("inputs").isDirectory() || !lstatSync(manifest).isFile()) throw Error("Select a Garden draft.");
  const entries = JSON.parse(readFileSync(manifest, "utf8"));
  if (!Array.isArray(entries)) throw Error("Invalid Garden manifest");
  const wanted = live(entries.map(({ path }) => String(path).slice(1)));
  for (const { name, path } of entries) {
    if (path === "/index.html" && !wanted("index.html")) continue;
    if (
      typeof name !== "string" ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name) ||
      typeof path !== "string" ||
      !path.startsWith("/") ||
      (name === "Selected-Garden.html") !== (path === `/${entry}`)
    )
      throw Error("Invalid Garden file mapping");
    add(join("inputs", name), path.slice(1));
  }
} else {
  const found = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((item) => !item.isDirectory())
    .map((item) => join(item.parentPath, item.name));
  const wanted = live(found.map((path) => relative(root, path)));
  for (const path of found) if (wanted(relative(root, path))) add(path, relative(root, path));
}

if (files[0]?.path !== join(root, entry)) throw Error(`Missing ${entry}`);
if (restore) console.log(root);
else {
  for (const { path } of files) {
    const rel = relative(root, path);
    if (!THEME_FILES.has(rel)) continue;
    const html = readFileSync(path, "utf8");
    if (!html.trim()) throw Error(`Blank ${rel}`);
    if (hasRetiredBlock(html))
      throw Error(`${rel} uses data-garden-portfolio, which stays empty. Move the page to live templates as build.md describes.`);
    const { issues } = validateStaticHtml(html);
    if (issues.length) throw Error(issues.join("\n"));
  }
  console.log(JSON.stringify(files));
}
