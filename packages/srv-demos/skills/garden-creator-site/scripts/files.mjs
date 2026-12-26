import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export const THEME_FILES = new Set(["index.html", "home.html", "post.html", "page.html", "tag.html"]);

const ALLOWED_LINK_RELS = new Set(["canonical", "alternate", "me", "author", "license"]);

export function validateStaticHtml(html) {
  const issues = [];
  if (typeof html !== "string" || !html.trim()) {
    return { cleanHtml: "", issues: ["Empty HTML document."] };
  }

  const scripts = [];
  const styles = [];
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (full, body) => {
      scripts.push(body);
      const openTag = full.slice(0, full.indexOf(">") + 1);
      return `${openTag}</script>`;
    })
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (full, body) => {
      styles.push(body);
      const openTag = full.slice(0, full.indexOf(">") + 1);
      return `${openTag}</style>`;
    });

  if (!/<(?:!doctype|html|head|body|main|header|section|article|div)\b/i.test(stripped)) {
    issues.push("Missing valid HTML markup.");
  }
  if (/<[a-zA-Z][^>]*\s+on[a-zA-Z]+\s*=/m.test(stripped)) {
    issues.push("Inline event handler attributes are not allowed in static Garden HTML.");
  }
  if (/<(?:script|img|iframe|audio|video|source|embed|object)\b[^>]*\b(?:src|data)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(stripped)) {
    issues.push("External subresource URLs are not allowed in static Garden HTML.");
  }
  if (/<img\b[^>]*\bsrcset\s*=\s*["'][^"']*(?:https?:)?\/\//i.test(stripped)) {
    issues.push("External image srcset URLs are not allowed in static Garden HTML.");
  }

  for (const match of stripped.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/\bhref\s*=\s*["']?\s*(?:https?:)?\/\//i.test(tag)) continue;
    const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const relTokens = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!relTokens.length || relTokens.some((token) => !ALLOWED_LINK_RELS.has(token))) {
      issues.push("External <link> stylesheets, fonts, or icons are not allowed in static Garden HTML.");
      break;
    }
  }

  const inlineStyles = [...stripped.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2] ?? "");
  for (const css of [...styles, ...inlineStyles]) {
    if (/@import\s+(?:url\(\s*)?["']?\s*(?:https?:)?\/\//i.test(css)) {
      issues.push("External CSS @import rules are not allowed.");
      break;
    }
    if (/url\(\s*["']?\s*(?:https?:)?\/\//i.test(css)) {
      issues.push("External CSS url() resources are not allowed.");
      break;
    }
  }

  for (const code of scripts) {
    if (/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/.test(code) || /\bnavigator\.sendBeacon\b/.test(code)) {
      issues.push("Network requests (fetch, XHR, WebSocket, EventSource, sendBeacon) are not allowed.");
      break;
    }
    if (/\b(?:localStorage|sessionStorage|indexedDB)\b/.test(code)) {
      issues.push("Browser storage APIs (localStorage, sessionStorage, indexedDB) are not allowed.");
      break;
    }
  }

  return { cleanHtml: html, issues };
}

if (import.meta.main) {
  const out = process.argv[2];
  const restore = out === "--restore";
  if (!restore && (!out || !realpathSync(out).startsWith(`${realpathSync(".")}/`))) {
    throw Error("Pass a site folder under the workspace.");
  }
  const root = restore ? mkdtempSync("revision-") : relative(".", out);
  const files = [];
  let total = 0;

  function add(source, name) {
    if (
      !name ||
      name.split("/").some((part) => !part || part.startsWith(".")) ||
      /[\\?#%:\p{Cc}]/u.test(name) ||
      (!THEME_FILES.has(name) && !/\.(?:avif|gif|ico|jpe?g|png|svg|webp|woff2?|ttf|otf|css|m?js|mp4|webm|mp3|ogg|wav)$/i.test(name))
    ) {
      throw Error(`Unexpected file: ${name}`);
    }
    const path = join(root, name);
    const stat = lstatSync(source);
    if (path.length > 512 || !stat.isFile() || !stat.size || stat.size > 16 * 1024 * 1024) {
      throw Error(`Check path and file size: ${path}`);
    }
    total += stat.size;
    if (total > 24 * 1024 * 1024 || files.length >= 19) {
      throw Error("Keep at most 19 files and 24 MiB.");
    }
    if (restore) {
      mkdirSync(dirname(path), { recursive: true });
      copyFileSync(source, path, constants.COPYFILE_EXCL);
    }
    if (name === "index.html") files.unshift({ path });
    else files.push({ path });
  }

  if (restore) {
    const manifest = "inputs/Selected-Garden.json";
    if (!lstatSync("inputs").isDirectory() || !lstatSync(manifest).isFile()) {
      throw Error("Select a Garden draft.");
    }
    const entries = JSON.parse(readFileSync(manifest, "utf8"));
    if (!Array.isArray(entries)) throw Error("Invalid Garden manifest");
    for (const { name, path } of entries) {
      if (
        typeof name !== "string" ||
        !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name) ||
        typeof path !== "string" ||
        !path.startsWith("/") ||
        (name === "Selected-Garden.html") !== (path === "/index.html")
      ) {
        throw Error("Invalid Garden file mapping");
      }
      add(join("inputs", name), path.slice(1));
    }
  } else {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const path = join(entry.parentPath, entry.name);
      add(path, relative(root, path));
    }
  }

  const home = join(root, "index.html");
  if (files[0]?.path !== home) throw Error("Missing index.html");
  if (restore) {
    console.log(root);
  } else {
    for (const entry of files) {
      const rel = relative(root, entry.path);
      if (!THEME_FILES.has(rel)) continue;
      const html = readFileSync(entry.path, "utf8");
      if (!html.trim()) throw Error(`Blank ${rel}`);
      const { issues } = validateStaticHtml(html);
      if (issues.length) throw Error(issues.join("\n"));
    }
    console.log(JSON.stringify(files));
  }
}
