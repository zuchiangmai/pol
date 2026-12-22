import { createHash } from "node:crypto";
import type { PagePreview } from "@pol/city-head/head";
import { type IconType, iconType, pictureSize } from "@pol/contract/logo";
import { decodeHTML, decodeHTMLAttribute } from "entities";
import { ELEMENT_NODE, parse, TEXT_NODE, walkSync } from "ultrahtml";
import {
  type CreditedWorkSummary,
  escapeHtml,
  escapeMdLabel,
  extractCardSameAs,
  extractStaticHtmlSeo,
  formatMarkdownTwin,
  siteOf,
} from "./seo.ts";

const MAX_HTML_BYTES = 524_288;
const MAX_PICTURE_BYTES = 3_145_728;
const map = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, limit = 200) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "");

export function sitePath(files: Record<string, unknown>, want: string): string | undefined {
  return (want.endsWith("/") ? [`${want}index.html`] : [want, `${want}.html`, `${want}/index.html`]).find((p) => map(files[p]));
}

function tags(html: string) {
  const meta = new Map<string, string>();
  let icon = "",
    portrait = "",
    anyImage = "",
    title = "",
    heading = "";
  walkSync(parse(html), (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const tag = node.name.toLowerCase();
    const attrs = node.attributes;
    if (tag === "meta") {
      const key = (attrs.property || attrs.name || "").toLowerCase();
      if (key && attrs.content && !meta.has(key)) meta.set(key, decodeHTMLAttribute(attrs.content));
    }
    if (tag === "link" && !icon && attrs.href && /(?:^|\s)icon(?:$|\s)/i.test(attrs.rel ?? "")) icon = decodeHTMLAttribute(attrs.href);
    if (tag === "img" && attrs.src) {
      const src = decodeHTMLAttribute(attrs.src);
      if (!anyImage) anyImage = src;
      const parent = node.parent;
      if (
        !portrait &&
        (Object.hasOwn(attrs, "data-share-image") ||
          Object.hasOwn(attrs, "data-owner") ||
          /(?:^|\s)portrait(?:$|\s)/.test(attrs.class ?? "") ||
          (parent?.type === ELEMENT_NODE && /(?:^|\s)portrait(?:$|\s)/.test(parent.attributes.class ?? "")))
      )
        portrait = src;
    }
    if ((tag === "title" && !title) || (tag === "h1" && !heading)) {
      const label = text(decodeHTML(node.children.map((c) => (c.type === TEXT_NODE ? c.value : "")).join(" ")));
      if (tag === "title") title = label;
      else heading = text(decodeHTMLAttribute(attrs["aria-label"] ?? "")) || label;
    }
  });
  return {
    author: text(meta.get("og:site_name") || meta.get("author"), 100),
    title:
      text(meta.get("og:title") || meta.get("twitter:title")) ||
      (portrait && heading && title.startsWith(`${heading} · `) ? heading : title),
    description: text(meta.get("og:description") || meta.get("twitter:description") || meta.get("description"), 400),
    article: meta.get("og:type") === "article",
    image: meta.get("og:image") || meta.get("twitter:image"),
    icon,
    portrait,
    anyImage,
    heading,
  };
}

type Read = (file: unknown, limit: number, prefix?: boolean) => Promise<Uint8Array | undefined>;
type PictureType = IconType | "image/webp";
export interface Picture {
  readonly bytes: Uint8Array;
  readonly type: PictureType;
  readonly w: number;
  readonly h: number;
  readonly wide: boolean;
  readonly version: string;
}

function webpSize(bytes: Uint8Array): { readonly w: number; readonly h: number } | undefined {
  if (bytes.length < 30) return undefined;
  const tag = (i: number) => String.fromCharCode(bytes[i] ?? 0, bytes[i + 1] ?? 0, bytes[i + 2] ?? 0, bytes[i + 3] ?? 0);
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP") return undefined;
  const u16 = (i: number) => (bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8);
  const u24 = (i: number) => u16(i) | ((bytes[i + 2] ?? 0) << 16);
  const chunk = tag(12);
  if (chunk === "VP8X") return { w: u24(24) + 1, h: u24(27) + 1 };
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const bits = (u16(21) | (u16(23) << 16)) >>> 0;
    return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 " && ((bytes[20] ?? 1) & 1) === 0 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { w: u16(26) & 0x3fff, h: u16(28) & 0x3fff };
  }
  return undefined;
}

export function pictureOf(bytes: Uint8Array | undefined): Picture | undefined {
  if (!bytes || bytes.length > MAX_PICTURE_BYTES) return undefined;
  for (const type of ["image/jpeg", "image/png", "image/webp"] as const) {
    const size = type === "image/webp" ? webpSize(bytes) : pictureSize(type, bytes);
    if (!size || size.w <= 0 || size.h <= 0 || size.w > 8192 || size.h > 8192) continue;
    return {
      bytes,
      type,
      w: size.w,
      h: size.h,
      wide: size.w / size.h >= 1.5,
      version: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
    };
  }
  return undefined;
}

function localPath(path: string, src: string, name: string, site: string | undefined) {
  if (!src || src.length > 2048 || src.startsWith("//") || src.includes("\\")) return undefined;
  try {
    const base = new URL(path, site || "https://site.invalid");
    const url = new URL(src, base);
    if (url.origin !== base.origin || !/^https?:$/.test(url.protocol)) return undefined;
    const file = decodeURIComponent(url.pathname);
    for (const prefix of [`/@${name}/`, `/.well-known/pol-garden/site/${name}/`])
      if (file.startsWith(prefix)) return file.slice(prefix.length - 1);
    return file;
  } catch {
    return undefined;
  }
}

export interface Preview {
  readonly page: PagePreview;
  readonly image?: Picture;
  readonly icon?: Picture;
  readonly sameAs?: readonly string[];
}

interface GardenPreviewExtra {
  readonly creditedWorks?: readonly CreditedWorkSummary[];
  readonly gardenPages?: readonly { readonly title: string; readonly text: string }[];
  readonly nativePage?: { readonly segment: string; readonly title: string; readonly text: string };
}

function canonicalSubpathOf(leaf: string | undefined, files: Record<string, unknown>): string {
  if (!leaf || leaf === "/index.html") return "";
  let rawSub: string;
  if (leaf.endsWith("/index.html")) {
    rawSub = leaf.slice(0, -"/index.html".length);
  } else if (leaf.endsWith(".html") && !map(files[leaf.slice(0, -5)])) {
    rawSub = leaf.slice(0, -5);
  } else {
    rawSub = leaf;
  }
  if (!rawSub || rawSub === "/") return "";
  return rawSub
    .split("/")
    .map((seg, i) => (i === 0 ? "" : encodeURIComponent(seg)))
    .join("/");
}

export async function gardenPreview(
  name: string,
  path: string,
  index: Record<string, unknown>,
  card: Record<string, unknown> | undefined,
  site: string | undefined,
  read: Read,
  extra?: GardenPreviewExtra,
): Promise<Preview | undefined> {
  if (index.off === true || (index.kind !== "static" && index.kind !== "garden")) return undefined;
  const siteOrigin = siteOf(site);
  const files = map(index.files) ? index.files : {};
  const snap = map(index.coverSnap) ? index.coverSnap : {};
  const home = "/index.html";
  const leaf = index.kind === "static" ? sitePath(files, path) : undefined;
  const nativePage = index.kind === "garden" && path !== "/" ? extra?.nativePage : undefined;
  if (path !== "/" && !leaf && !nativePage) return undefined;
  const collect = async (file: string) => {
    const bytes = await read(files[file], MAX_HTML_BYTES, true);
    if (!bytes) return undefined;
    const html = new TextDecoder().decode(bytes);
    return { ...tags(html), seo: extractStaticHtmlSeo(html, siteOrigin) };
  };
  const root = index.kind === "static" ? await collect(home) : undefined;
  const current = leaf && leaf !== home ? await collect(leaf) : root;
  const author = root?.author || text(card?.name, 100) || text(snap.headline, 100) || root?.heading || root?.title || `@${name}`;
  const title = nativePage ? text(nativePage.title) || author : current?.title || author;
  const description = nativePage
    ? text(nativePage.text, 400) || text(snap.subline, 400) || text(card?.bio, 400)
    : current?.description || root?.description || text(snap.subline, 400) || text(card?.bio, 400);
  const load = async (src: string | undefined, base = home) => {
    if (!src) return undefined;
    if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src))
      return pictureOf(Buffer.from(src.slice(src.indexOf(",") + 1), "base64"));
    const file = localPath(base, src, name, site);
    return file ? pictureOf(await read(files[file], MAX_PICTURE_BYTES)) : undefined;
  };
  const cover = typeof snap.coverCid === "string" ? Object.values(files).find((f) => map(f) && f.hash === snap.coverCid) : undefined;
  const avatar = map(card?.avatar) ? card.avatar.file : undefined;
  const fallbackImg = root?.anyImage && root.anyImage !== root.portrait ? await load(root.anyImage) : undefined;
  const image =
    (current !== root ? await load(current?.image, leaf) : undefined) ??
    (await load(root?.image)) ??
    (await load("/cover.jpg")) ??
    (await load("/cover.png")) ??
    (await load("/cover.webp")) ??
    (await load(root?.portrait)) ??
    (await load("/poster.jpg")) ??
    (await load("/poster.webp")) ??
    (fallbackImg && fallbackImg.w >= 200 && fallbackImg.h >= 200 ? fallbackImg : undefined) ??
    pictureOf(await read(cover, MAX_PICTURE_BYTES)) ??
    pictureOf(await read(avatar, MAX_PICTURE_BYTES));
  const candidate = await load(root?.icon);
  const icon =
    candidate && candidate.type !== "image/webp" && iconType(candidate.type, candidate.bytes)
      ? { ...candidate, type: candidate.type }
      : image && image.type !== "image/webp" && iconType(image.type, image.bytes)
        ? { ...image, type: image.type }
        : undefined;
  const suffix = path.split("/").map(encodeURIComponent).join("/");
  const href = (kind: string, p: Picture) => `/.well-known/pol-garden/${kind}/${name}${suffix}?v=${p.version}`;
  const canonicalPath = nativePage ? `/@${name}/${encodeURIComponent(nativePage.segment)}` : `/@${name}${canonicalSubpathOf(leaf, files)}`;
  const imagePath = image ? href("preview", image) : undefined;

  const bodyParts: string[] = [];
  const extracted = current?.seo;
  if (nativePage) {
    if (title) bodyParts.push(`<h1>${escapeHtml(title)}</h1>`);
    const nativeBody = nativePage.text.replace(/\s+/g, " ").trim().slice(0, 4000);
    if (nativeBody && nativeBody !== title) bodyParts.push(`<p>${escapeHtml(nativeBody)}</p>`);
  } else if (extracted?.blocksHtml) {
    if (!extracted.hasH1 && title) bodyParts.push(`<h1>${escapeHtml(title)}</h1>`);
    bodyParts.push(extracted.blocksHtml);
  } else {
    if (title) bodyParts.push(`<h1>${escapeHtml(title)}</h1>`);
    if (description && description !== title) bodyParts.push(`<p>${escapeHtml(description)}</p>`);
    if (index.kind === "garden" && extra?.gardenPages?.length) {
      let used = 0;
      for (const gp of extra.gardenPages) {
        const h = gp.title.trim();
        const p = gp.text.replace(/\s+/g, " ").trim().slice(0, 600);
        const chunk = `${h ? `<h2>${escapeHtml(h)}</h2>` : ""}${p ? `<p>${escapeHtml(p)}</p>` : ""}`;
        if (!chunk) continue;
        used += Buffer.byteLength(chunk, "utf8");
        if (used > 16_384) break;
        bodyParts.push(chunk);
      }
    }
  }
  const creditedWorks = extra?.creditedWorks ?? [];
  const workPathOf = (w: CreditedWorkSummary) => w.primaryPath ?? `/archive/b/${w.slug}`;
  if (creditedWorks.length > 0) {
    const items = creditedWorks.map((w) => `<li><a href="${escapeHtml(workPathOf(w))}">${escapeHtml(w.title)}</a></li>`).join("");
    bodyParts.push(`<section><h2>Published Works</h2><ul>${items}</ul></section>`);
  }
  const bodyHtml = bodyParts.join("");

  const sameAs = [...new Set([...(root?.seo.sameAs ?? []), ...(current?.seo.sameAs ?? []), ...extractCardSameAs(card, siteOrigin)])].slice(
    0,
    24,
  );

  const jsonLd: Record<string, unknown>[] = [];
  if (siteOrigin) {
    const personId = `${siteOrigin}/@${name}#person`;
    const personUrl = `${siteOrigin}/@${name}`;
    const personBio = root?.description || text(card?.bio, 400) || description;
    jsonLd.push(
      {
        "@type": "ProfilePage",
        "@id": `${siteOrigin}${canonicalPath}#profile`,
        name: title,
        url: `${siteOrigin}${canonicalPath}`,
        mainEntity: { "@id": personId },
        isPartOf: { "@id": `${siteOrigin}/#website` },
      },
      {
        "@type": "Person",
        "@id": personId,
        name: author,
        alternateName: `@${name}`,
        url: personUrl,
        ...(personBio ? { description: personBio } : {}),
        ...(imagePath ? { image: `${siteOrigin}${imagePath}` } : {}),
        memberOf: { "@id": `${siteOrigin}/#organization` },
        ...(sameAs.length > 0 ? { sameAs } : {}),
      },
    );
  }
  const pageLang = current?.seo.lang ?? root?.seo.lang;
  const base = siteOrigin ?? "";
  const mdSections: string[] = [];
  if (description && description !== title) mdSections.push(description);
  if (extracted?.markdownBlocks.length) {
    let listRun: string[] = [];
    const flushList = () => {
      if (listRun.length > 0) {
        mdSections.push(listRun.join("\n"));
        listRun = [];
      }
    };
    for (let i = 0; i < extracted.markdownBlocks.length; i++) {
      const b = extracted.markdownBlocks[i];
      if (!b) continue;
      if (i === 0 && b.kind === "h1" && b.text === title) continue;
      if (b.kind === "p" && b.text === description) continue;
      if (b.kind === "li") {
        listRun.push(`- ${b.text}`);
        continue;
      }
      flushList();
      if (b.kind === "h1" || b.kind === "h2") mdSections.push(`## ${b.text}`);
      else if (b.kind === "h3") mdSections.push(`### ${b.text}`);
      else if (b.kind === "quote") mdSections.push(`> ${b.text}`);
      else mdSections.push(b.text);
    }
    flushList();
  } else if (index.kind === "garden" && extra?.gardenPages?.length) {
    let used = 0;
    for (const gp of extra.gardenPages) {
      const h = gp.title.trim();
      const p = gp.text.replace(/\s+/g, " ").trim().slice(0, 600);
      const chunk = [h ? `## ${h}` : "", p].filter(Boolean).join("\n\n");
      if (!chunk) continue;
      used += Buffer.byteLength(chunk, "utf8");
      if (used > 16_384) break;
      mdSections.push(chunk);
    }
  }
  if (path === "/" && sameAs.length > 0) {
    mdSections.push(["## Links", "", ...sameAs.map((u) => `- ${u}`)].join("\n"));
  }
  if (creditedWorks.length > 0) {
    mdSections.push(
      ["## Published Works", "", ...creditedWorks.map((w) => `- [${escapeMdLabel(w.title)}](${base}${workPathOf(w)}.md)`)].join("\n"),
    );
  }
  const markdown = formatMarkdownTwin({
    title,
    url: `${base}${canonicalPath}`,
    language: pageLang ?? "en",
    author,
    bodySections: mdSections,
  });

  return {
    page: {
      author,
      title,
      description,
      article: current?.article === true,
      canonicalPath,
      markdown,
      markdownPath: `${canonicalPath}.md`,
      feedPath: `/@${name}/feed.xml`,
      ...(pageLang ? { lang: pageLang } : {}),
      ...(bodyHtml ? { bodyHtml } : {}),
      ...(jsonLd.length > 0 ? { jsonLd } : {}),
      ...(image && imagePath ? { image: { path: imagePath, wide: image.wide } } : {}),
      ...(icon ? { icon: { href: href("icon", icon), type: icon.type } } : {}),
    },
    ...(image ? { image } : {}),
    ...(icon ? { icon } : {}),
    ...(sameAs.length > 0 ? { sameAs } : {}),
  };
}
