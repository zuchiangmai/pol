import { createHash } from "node:crypto";
import type { PagePreview } from "@pol/city-head/head";
import { type IconType, iconType, pictureSize } from "@pol/contract/logo";
import { decodeHTML, decodeHTMLAttribute } from "entities";
import { ELEMENT_NODE, parse, TEXT_NODE, walkSync } from "ultrahtml";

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
    if (tag === "img" && !portrait && attrs.src) {
      const parent = node.parent;
      if (
        Object.hasOwn(attrs, "data-share-image") ||
        Object.hasOwn(attrs, "data-owner") ||
        /(?:^|\s)portrait(?:$|\s)/.test(attrs.class ?? "") ||
        (parent?.type === ELEMENT_NODE && /(?:^|\s)portrait(?:$|\s)/.test(parent.attributes.class ?? ""))
      )
        portrait = decodeHTMLAttribute(attrs.src);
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
    heading,
  };
}

type Read = (file: unknown, limit: number, prefix?: boolean) => Promise<Uint8Array | undefined>;
interface Picture {
  readonly bytes: Uint8Array;
  readonly type: IconType;
  readonly wide: boolean;
  readonly version: string;
}

function picture(bytes: Uint8Array | undefined): Picture | undefined {
  if (!bytes || bytes.length > MAX_PICTURE_BYTES) return undefined;
  for (const type of ["image/jpeg", "image/png"] as const) {
    const size = pictureSize(type, bytes);
    if (!size || size.w <= 0 || size.h <= 0 || size.w > 8192 || size.h > 8192) continue;
    return { bytes, type, wide: size.w / size.h >= 1.5, version: createHash("sha256").update(bytes).digest("hex").slice(0, 16) };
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
}

export async function gardenPreview(
  name: string,
  path: string,
  index: Record<string, unknown>,
  card: Record<string, unknown> | undefined,
  site: string | undefined,
  read: Read,
): Promise<Preview | undefined> {
  if (index.off === true || (index.kind !== "static" && index.kind !== "garden")) return undefined;
  const files = map(index.files) ? index.files : {};
  const snap = map(index.coverSnap) ? index.coverSnap : {};
  const home = "/index.html";
  const leaf = index.kind === "static" ? sitePath(files, path) : undefined;
  if (path !== "/" && !leaf) return undefined;
  const collect = async (file: string) => {
    const bytes = await read(files[file], MAX_HTML_BYTES, true);
    return bytes ? tags(new TextDecoder().decode(bytes)) : undefined;
  };
  const root = index.kind === "static" ? await collect(home) : undefined;
  const current = leaf && leaf !== home ? await collect(leaf) : root;
  const author = root?.author || text(card?.name, 100) || text(snap.headline, 100) || root?.heading || root?.title || `@${name}`;
  const title = current?.title || author;
  const description = current?.description || root?.description || text(snap.subline, 400) || text(card?.bio, 400);
  const load = async (src: string | undefined, base = home) => {
    if (!src) return undefined;
    if (/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(src))
      return picture(Buffer.from(src.slice(src.indexOf(",") + 1), "base64"));
    const file = localPath(base, src, name, site);
    return file ? picture(await read(files[file], MAX_PICTURE_BYTES)) : undefined;
  };
  const cover = typeof snap.coverCid === "string" ? Object.values(files).find((f) => map(f) && f.hash === snap.coverCid) : undefined;
  const avatar = map(card?.avatar) ? card.avatar.file : undefined;
  const image =
    (current !== root ? await load(current?.image, leaf) : undefined) ??
    (await load(root?.image)) ??
    (await load("/cover.jpg")) ??
    (await load("/cover.png")) ??
    (await load(root?.portrait)) ??
    (await load("/poster.jpg")) ??
    picture(await read(cover, MAX_PICTURE_BYTES)) ??
    picture(await read(avatar, MAX_PICTURE_BYTES));
  const candidate = await load(root?.icon);
  const icon =
    candidate && iconType(candidate.type, candidate.bytes) ? candidate : image && iconType(image.type, image.bytes) ? image : undefined;
  const suffix = path.split("/").map(encodeURIComponent).join("/");
  const href = (kind: string, p: Picture) => `/.well-known/pol-garden/${kind}/${name}${suffix}?v=${p.version}`;
  return {
    page: {
      author,
      title,
      description,
      article: current?.article === true,
      ...(image ? { image: { path: href("preview", image), wide: image.wide } } : {}),
      ...(icon ? { icon: { href: href("icon", icon), type: icon.type } } : {}),
    },
    ...(image ? { image } : {}),
    ...(icon ? { icon } : {}),
  };
}
