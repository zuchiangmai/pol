import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { loadImage } from "@napi-rs/canvas";
import { probeImageMeta } from "@pol/app-kit";
import { cleanManuscript, normalizeArticleLang } from "@pol/app-kit/kinds";
import { Cid, RAW } from "@pol/zu";

interface Reference {
  readonly path: string;
  readonly body?: string | undefined;
  readonly cover?: string | undefined;
  readonly images?: readonly (string | null)[];
}

type Read = (path: string) => Promise<Uint8Array>;

const decoder = new TextDecoder();
const workPath = /^\/archive\/b\/[a-z0-9-]+(?:\?article=[\w-]+)?$/;
const rasl = "/.well-known/rasl/";

function rawCid(text: string) {
  const cid = Cid.parse(text);
  if (cid.codec !== RAW || cid.toString() !== text) throw Error("invalid CID");
  return cid;
}

function picture(site: string, url: string) {
  const path = url.startsWith(site + rasl) ? url.slice(site.length) : url;
  if (!path.startsWith(rasl)) throw Error("non-local image");
  return rawCid(path.slice(rasl.length)).toString();
}

async function blob(read: Read, key: string) {
  const cid = rawCid(key);
  const bytes = await read(rasl + key);
  if (!cid.matches(bytes)) throw Error("CID mismatch");
  return bytes;
}

async function imageSize(read: Read, key: string) {
  const bytes = await blob(read, key);
  const meta = probeImageMeta(bytes);
  if (!meta || meta.w * meta.h > 40_000_000) throw Error("unsupported image");
  const decoded = await loadImage(Buffer.from(bytes));
  if (!decoded.width || !decoded.height) throw Error("image decode");
  return meta;
}

function checkManuscript(bytes: Uint8Array, sections: string, ids: string[], lang: string) {
  const raw = JSON.parse(decoder.decode(bytes));
  const doc = cleanManuscript(raw);
  if (!doc) throw Error("invalid manuscript");
  if (raw.lang && normalizeArticleLang(raw.lang) !== lang) throw Error("wrong source language");
  const blocks = doc.sections.flatMap((s) => s.paragraphs);
  const rendered = Array.from(sections.matchAll(/<(figure|p|li|h3)\b/g), (m) => m[1]);
  let figure = 0;
  if (blocks.length !== rendered.length) throw Error("incomplete text or figures");
  for (const [i, p] of blocks.entries()) {
    if ((p.kind === "figure") !== (rendered[i] === "figure")) throw Error("wrong figure position");
    if (p.kind === "figure") {
      const cid = ids[figure++];
      if (!cid || (p.cid && cid !== p.cid)) throw Error("wrong figure");
    }
  }
  if (figure !== ids.length) throw Error("extra figures");
}

export async function auditRecaps(site: string, read: Read, references: readonly Reference[] = [], markdownOnly = false) {
  const paths = new Set<string>();
  const collect = (xml: string) => {
    for (const [, url] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      if (!url?.startsWith(`${site}/`)) continue;
      const path = url.slice(site.length);
      if (workPath.test(path)) paths.add(path);
    }
  };
  const sitemapFiles = ["/sitemap.xml", "/sitemap-pages.xml", "/sitemap-archive.xml"];
  const seenSitemaps = new Set<string>();
  for (const file of sitemapFiles) {
    let xml: string;
    try {
      xml = decoder.decode(await read(file));
    } catch {
      continue;
    }
    seenSitemaps.add(file);
    if (xml.includes("<sitemapindex")) {
      for (const [, url] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
        if (!url?.startsWith(`${site}/`)) continue;
        const child = url.slice(site.length);
        if (!child.startsWith("/sitemap") || seenSitemaps.has(child)) continue;
        seenSitemaps.add(child);
        try {
          collect(decoder.decode(await read(child)));
        } catch {
          // A listed child sitemap that is temporarily unavailable is skipped.
        }
      }
    } else {
      collect(xml);
    }
  }
  if (!paths.size) throw Error("No Archive editions in sitemap");
  const baseline = new Map<string, Reference>();
  for (const ref of references) {
    if (!workPath.test(ref.path)) throw Error("Invalid reference path");
    baseline.set(ref.path, ref);
  }
  const requests = new Map<string, ReturnType<typeof imageSize>>();
  async function inspect(path: string) {
    const previous = baseline.get(path);
    const errors: string[] = [];
    if (!paths.has(path)) errors.push("absent from sitemap");
    let body: string | undefined;
    let cover: string | undefined;
    const images: (string | null)[] = [];
    let lang: string | undefined;
    let stage = "markdown";
    try {
      const md = decoder.decode(await read(path.replace(/(?=\?|$)/, ".md")));
      lang = /^language: "([^"]+)"$/m.exec(md)?.[1];
      const selected = new URL(path, site).searchParams.get("article");
      if (!lang || (selected && selected !== "orig" && lang !== selected)) throw Error("wrong language");
      const hero = /^cover: "([^"]+)"$/m.exec(md)?.[1];
      if (hero) cover = picture(site, hero);
      for (const [, url] of md.matchAll(/^!\[.*\]\(([^)\n]*)\)$/gm)) {
        if (url?.startsWith("slide:") || url?.startsWith("photo:")) {
          errors.push(`unresolved ${url}`);
          images.push(null);
        } else images.push(picture(site, url ?? ""));
      }
      if (previous?.cover && previous.cover !== cover) errors.push("changed cover");
      const old = previous?.images;
      if (old && (old.length !== images.length || old.some((v, i) => v !== null && images[i] !== v))) errors.push("changed figures");
      const inline = images.filter((id) => id !== null);
      const expected = cover ? [cover, ...inline] : inline;
      const actual = [];
      for (const key of expected) {
        stage = `image ${key}`;
        let check = requests.get(key);
        if (!check) {
          check = imageSize(read, key);
          requests.set(key, check);
        }
        actual.push(await check);
      }
      if (!markdownOnly) {
        stage = "reader";
        const html = decoder.decode(await read(path));
        const article = /<article\b([^>]*)>([\s\S]*?)<\/article>/.exec(html);
        body = /\bdata-archive-body="([^"]+)"/.exec(article?.[1] ?? "")?.[1];
        if (!body || !article?.[1]?.includes(` lang="${lang}"`)) throw Error("missing edition");
        if (previous?.body && previous.body !== body) errors.push("changed body");
        const content = article[2] ?? "";
        const tags = [...content.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
        if (content.includes('data-cover="true"') !== Boolean(cover) || tags.length !== expected.length)
          throw Error("image count or cover");
        for (const [i, tag] of tags.entries()) {
          if (!tag.includes(` src="${rasl}${expected[i]}"`)) throw Error("image order");
          const size = actual[i];
          if (!tag.includes(` width="${size?.w}"`) || !tag.includes(` height="${size?.h}"`)) throw Error("image dimensions");
        }
        stage = "source";
        const sections = [...content.matchAll(/<section\b[^>]*>([\s\S]*?)<\/section>/g)].map((m) => m[1]).join("");
        checkManuscript(await blob(read, body), sections, inline, lang);
      }
    } catch (error) {
      errors.push(`${stage}: ${error instanceof Error ? error.message : "failed"}`);
    }
    return { path, lang, body, cover, images, errors };
  }
  const queue = [...new Set([...paths, ...baseline.keys()])];
  const editions: Awaited<ReturnType<typeof inspect>>[] = [];
  async function worker() {
    for (let path = queue.pop(); path; path = queue.pop()) editions.push(await inspect(path));
  }
  await Promise.all([worker(), worker(), worker()]);
  editions.sort((a, b) => a.path.localeCompare(b.path));
  const works = new Set(editions.map((e) => e.path.split("?")[0])).size;
  const failed = editions.filter((e) => e.errors.length).length;
  return { site, works, failed, images: requests.size, editions };
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { baseline: { type: "string" }, "markdown-only": { type: "boolean" } },
  });
  const site = positionals[0];
  if (!site || positionals.length !== 1 || !/^https?:\/\//.test(site) || new URL(site).origin !== site)
    throw Error("Usage: node scripts/audit-recaps.ts <origin> [--baseline report.json] [--markdown-only]");
  let retries = 0;
  const read: Read = async (path) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(site + path, {
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
          headers: { "cache-control": "no-cache" },
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw Error(`HTTP ${response.status}`);
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!bytes.length) throw Error("empty response");
        return bytes;
      } catch (err) {
        if (attempt >= 2) throw err;
        retries++;
        const kind = path.startsWith(rasl) ? "file" : path.split("?")[0]?.endsWith(".md") ? "markdown" : "page";
        const reason = err instanceof Error && /^HTTP \d{3}$/.test(err.message) ? err.message : err instanceof Error ? err.name : "error";
        console.error(`Retry ${attempt + 1} (${kind}, ${reason})`);
        await wait((attempt + 1) * 500);
      }
    }
  };
  const baseline = values.baseline ? JSON.parse(readFileSync(values.baseline, "utf8")) : undefined;
  if (baseline && (baseline.site !== site || !Array.isArray(baseline.editions))) throw Error("Expected a report for this origin");
  const result = await auditRecaps(site, read, baseline?.editions, values["markdown-only"]);
  console.log(JSON.stringify({ ...result, retries }, null, 2));
  if (result.failed) process.exitCode = 1;
}
