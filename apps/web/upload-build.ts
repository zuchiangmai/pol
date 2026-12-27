import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build, type Plugin } from "vite";
import { buildHantPacks, type Pack, readHansPack } from "../../scripts/hant-words.ts";
import { wordIdsIn } from "../../scripts/words-live.ts";

const entry = createRequire(import.meta.url).resolve("@pol/bundle-page/event-upload");

function template(html: string, scripts: string): string {
  const tags: string[] = [];
  const shell = html.replace(/<script type="module"[^>]*>[\s\S]*?<\/script>|<link rel="(?:modulepreload|stylesheet)"[^>]*>/g, (tag) => {
    tags.push(tag);
    return "";
  });
  if (!tags.some((tag) => tag.startsWith("<script"))) throw new Error("Missing city script");
  return shell.replace("</head>", () => `<template id="city-entry">${tags.join("")}</template>${scripts}</head>`);
}

async function words() {
  const dir = resolve(import.meta.dirname, "../../packages/locale/src/locale/l10n/packs");
  const packs: Record<string, Pack> = { "zh-Hans": readHansPack(), ...(await buildHantPacks()) };
  for (const file of readdirSync(dir)) {
    if (file.endsWith(".json")) packs[file.slice(0, -5)] = JSON.parse(readFileSync(join(dir, file), "utf8"));
  }
  const archive = resolve(import.meta.dirname, "../../market/archive/src");
  const ids = wordIdsIn([
    entry,
    ...[
      "client/add.tsx",
      "client/guest-page.tsx",
      "client/guest-gallery.tsx",
      "client/guest-actions.ts",
      "client/lib/image.ts",
      "guest-inbox.ts",
    ].map((file) => join(archive, file)),
  ]);
  const subset = (domain: Pack[string] | undefined) => Object.fromEntries(Object.entries(domain ?? {}).filter(([id]) => ids.has(id)));
  return JSON.stringify(
    Object.fromEntries(Object.entries(packs).map(([locale, pack]) => [locale, { archive: subset(pack.archive), os: subset(pack.os) }])),
  );
}

export function uploadDev(): Plugin {
  return {
    name: "pol-upload-dev",
    apply: "serve",
    async config() {
      return { define: { __UPLOAD_WORDS__: await words() } };
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const path = ctx.originalUrl?.split("?")[0] ?? ctx.path;
        if (!/^\/events\/[a-z0-9_-]+\/upload\/?$/.test(path)) return html;
        return template(html, `<script type="module" src="/@fs/${entry}"></script>`);
      },
    },
  };
}

export async function buildUpload(outDir: string, target: string[]): Promise<(html: string) => string> {
  const result = await build({
    configFile: false,
    root: import.meta.dirname,
    logLevel: "error",
    publicDir: false,
    define: { __UPLOAD_WORDS__: await words() },
    build: {
      target,
      outDir,
      emptyOutDir: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: entry,
        treeshake: { moduleSideEffects: (id) => id.endsWith(".css") || id.includes("node_modules/") },
        output: {
          entryFileNames: "assets/routes/upload-[hash].js",
          chunkFileNames: "assets/routes/upload-[name]-[hash].js",
          assetFileNames: "assets/routes/upload-[hash][extname]",
        },
      },
    },
  });
  if (Array.isArray(result) || !("output" in result)) throw new Error("Missing event upload build");
  const script = result.output.find((asset) => asset.type === "chunk" && asset.isEntry);
  const style = result.output.find((asset) => asset.fileName.endsWith(".css"));
  if (!script || !style) throw new Error("Missing event upload entry");
  return (html) =>
    template(html, `<link rel="stylesheet" href="/${style.fileName}"><script type="module" src="/${script.fileName}"></script>`);
}
