import type { MadeBlobs } from "@pol/host";
import type { Cid } from "@pol/zu";
import type { Card, Fetched, Fetcher } from "./link.ts";

export const INLINE_TEXT_MAX = 20_000;
export const FULL_CACHE_CHARS_MAX = 500_000;
const MAX_CACHED_PICTURES = 12;
const MAX_SINGLE_PICTURE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_PICTURE_BYTES = 16 * 1024 * 1024;

export interface CachedPicture {
  readonly ref: Cid;
  readonly mime: string;
  readonly size: number;
  readonly width: number;
  readonly height: number;
  readonly alt?: string;
}

export interface CachedPack {
  readonly ref: Cid;
  readonly mime: string;
  readonly size: number;
  readonly chars: number;
}

interface ExtractedSource {
  readonly title?: string;
  readonly desc?: string;
  readonly site?: string;
  readonly author?: string;
  readonly text: string;
  readonly images: readonly { readonly url: string; readonly alt?: string }[];
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function parseJsonMap(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return Object.fromEntries(Object.entries(raw));
}

function decodeJsonBytes(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8").decode(bytes));
  } catch {
    return null;
  }
}

export function isLinkOnlySocialUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/^m\./, "");
    return host === "instagram.com" || host === "facebook.com" || host === "fb.watch";
  } catch {
    return false;
  }
}

export function xSyndicationToken(tweetId: string): string {
  const num = Number(tweetId);
  if (!Number.isFinite(num) || num <= 0) return "a";
  return ((num / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "") || "a";
}

function stripTagsToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchJsonSafe(fetcher: Fetcher, url: string, timeoutMs: number): Promise<unknown> {
  try {
    const res = await fetcher(url, { maxBytes: 2 * 1024 * 1024, timeoutMs });
    return decodeJsonBytes(res.bytes);
  } catch {
    return null;
  }
}

function expandTweetText(tweet: Record<string, unknown>): string {
  const noteTweet = parseJsonMap(tweet.note_tweet);
  const noteResult = noteTweet ? parseJsonMap(noteTweet.note_tweet_results) : null;
  const noteInner = noteResult ? parseJsonMap(noteResult.result) : null;
  let text =
    (noteInner && typeof noteInner.text === "string" && noteInner.text.trim() !== ""
      ? noteInner.text
      : typeof tweet.text === "string"
        ? tweet.text
        : "") || "";
  const entities = parseJsonMap(tweet.entities);
  const urls = entities && Array.isArray(entities.urls) ? entities.urls : [];
  for (const item of urls) {
    const entry = parseJsonMap(item);
    if (!entry) continue;
    const shortUrl = typeof entry.url === "string" ? entry.url : "";
    const expanded = typeof entry.expanded_url === "string" ? entry.expanded_url : "";
    if (shortUrl && expanded) {
      text = text.split(shortUrl).join(expanded);
    }
  }
  text = text.replace(/\s*https?:\/\/t\.co\/[A-Za-z0-9]+\s*$/g, "").trim();
  return decodeEntities(text);
}

function collectTweetImages(tweet: Record<string, unknown>): { readonly url: string; readonly alt?: string }[] {
  const out: { readonly url: string; readonly alt?: string }[] = [];
  const seen = new Set<string>();
  const push = (rawUrl: unknown, rawAlt?: unknown): void => {
    if (typeof rawUrl !== "string" || !/^https?:\/\//i.test(rawUrl)) return;
    if (seen.has(rawUrl)) return;
    seen.add(rawUrl);
    const alt = typeof rawAlt === "string" && rawAlt.trim() !== "" ? rawAlt.trim().slice(0, 300) : undefined;
    out.push(alt ? { url: rawUrl, alt } : { url: rawUrl });
  };
  if (Array.isArray(tweet.photos)) {
    for (const p of tweet.photos) {
      const pm = parseJsonMap(p);
      if (pm) push(pm.url, pm.altText);
    }
  }
  if (Array.isArray(tweet.mediaDetails)) {
    for (const m of tweet.mediaDetails) {
      const mm = parseJsonMap(m);
      if (mm) push(mm.media_url_https, mm.ext_alt_text);
    }
  }
  const video = parseJsonMap(tweet.video);
  if (video) push(video.poster);
  return out;
}

async function extractXPost(url: URL, fetcher: Fetcher, timeoutMs: number): Promise<ExtractedSource | null> {
  const match = /^\/(?:i\/web|([^/]+))\/status(?:es)?\/(\d+)/i.exec(url.pathname);
  const tweetId = match?.[2];
  if (!tweetId) return null;
  const token = xSyndicationToken(tweetId);
  const synUrl = `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=${token}&lang=en`;
  const raw = parseJsonMap(await fetchJsonSafe(fetcher, synUrl, timeoutMs));
  if (raw && (typeof raw.text === "string" || raw.note_tweet !== undefined)) {
    const user = parseJsonMap(raw.user);
    const name = user && typeof user.name === "string" ? user.name.trim() : "";
    const handle = user && typeof user.screen_name === "string" ? user.screen_name.trim() : (match?.[1] ?? "");
    const author = name && handle ? `${name} (@${handle})` : handle ? `@${handle}` : name;
    let fullText = expandTweetText(raw);
    const images = [...collectTweetImages(raw)];
    const quoted = parseJsonMap(raw.quoted_tweet);
    if (quoted) {
      const qUser = parseJsonMap(quoted.user);
      const qHandle = qUser && typeof qUser.screen_name === "string" ? `@${qUser.screen_name}` : "";
      const qText = expandTweetText(quoted);
      if (qText) {
        const quotedLines = qText
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
        fullText = `${fullText}\n\n${qHandle ? `> ${qHandle}\n` : ""}${quotedLines}`.trim();
      }
      for (const img of collectTweetImages(quoted)) {
        if (!images.some((x) => x.url === img.url)) images.push(img);
      }
    }
    const firstLine =
      fullText
        .split("\n")
        .find((l) => l.trim() !== "")
        ?.trim() ?? "";
    const title = firstLine ? firstLine.slice(0, 120) : author ? `${author} on X` : "X Post";
    return {
      title,
      desc: fullText.slice(0, 400),
      site: "X",
      ...(author ? { author } : {}),
      text: fullText.slice(0, FULL_CACHE_CHARS_MAX),
      images: images.slice(0, MAX_CACHED_PICTURES),
    };
  }

  const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(url.toString())}&omit_script=true`;
  const oem = parseJsonMap(await fetchJsonSafe(fetcher, oembedUrl, timeoutMs));
  if (oem && typeof oem.html === "string") {
    const paraMatch = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(oem.html);
    const bodyText = stripTagsToText(paraMatch?.[1] ?? oem.html);
    const authorName = typeof oem.author_name === "string" ? oem.author_name.trim() : "";
    if (bodyText) {
      return {
        title: bodyText.split("\n")[0]?.slice(0, 120) || (authorName ? `${authorName} on X` : "X Post"),
        desc: bodyText.slice(0, 400),
        site: "X",
        ...(authorName ? { author: authorName } : {}),
        text: bodyText.slice(0, FULL_CACHE_CHARS_MAX),
        images: [],
      };
    }
  }
  return null;
}

function collectBlueskyEmbedImages(embed: Record<string, unknown> | null): { readonly url: string; readonly alt?: string }[] {
  if (!embed) return [];
  const out: { readonly url: string; readonly alt?: string }[] = [];
  const pushList = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      const m = parseJsonMap(entry);
      if (!m) continue;
      const imgUrl = typeof m.fullsize === "string" ? m.fullsize : typeof m.thumb === "string" ? m.thumb : "";
      if (!/^https?:\/\//i.test(imgUrl)) continue;
      const alt = typeof m.alt === "string" && m.alt.trim() !== "" ? m.alt.trim().slice(0, 300) : undefined;
      out.push(alt ? { url: imgUrl, alt } : { url: imgUrl });
    }
  };
  pushList(embed.images);
  const media = parseJsonMap(embed.media);
  if (media) pushList(media.images);
  if (typeof embed.thumbnail === "string" && /^https?:\/\//i.test(embed.thumbnail)) {
    out.push({ url: embed.thumbnail });
  }
  const external = parseJsonMap(embed.external);
  if (external && typeof external.thumb === "string" && /^https?:\/\//i.test(external.thumb)) {
    out.push({ url: external.thumb });
  }
  return out;
}

async function extractBlueskyPost(url: URL, fetcher: Fetcher, timeoutMs: number): Promise<ExtractedSource | null> {
  const match = /^\/profile\/([^/]+)\/post\/([a-z0-9]+)/i.exec(url.pathname);
  const actor = match?.[1];
  const rkey = match?.[2];
  if (!actor || !rkey) return null;
  let did = actor.startsWith("did:") ? actor : "";
  if (!did) {
    const resolved = parseJsonMap(
      await fetchJsonSafe(
        fetcher,
        `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`,
        timeoutMs,
      ),
    );
    if (resolved && typeof resolved.did === "string") did = resolved.did;
  }
  if (!did) return null;
  const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
  const threadWrap = parseJsonMap(
    await fetchJsonSafe(
      fetcher,
      `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=0`,
      timeoutMs,
    ),
  );
  const thread = threadWrap ? parseJsonMap(threadWrap.thread) : null;
  const post = thread ? parseJsonMap(thread.post) : null;
  if (!post) return null;
  const authorObj = parseJsonMap(post.author);
  const handle = authorObj && typeof authorObj.handle === "string" ? authorObj.handle : actor;
  const displayName = authorObj && typeof authorObj.displayName === "string" ? authorObj.displayName.trim() : "";
  const author = displayName ? `${displayName} (@${handle})` : `@${handle}`;
  const record = parseJsonMap(post.record);
  let text = record && typeof record.text === "string" ? record.text.trim() : "";
  const embed = parseJsonMap(post.embed);
  const images = collectBlueskyEmbedImages(embed);

  const quotedWrap = embed ? parseJsonMap(embed.record) : null;
  const quotedRec = quotedWrap ? (parseJsonMap(quotedWrap.value) ?? parseJsonMap(parseJsonMap(quotedWrap.record)?.value)) : null;
  if (quotedRec && typeof quotedRec.text === "string" && quotedRec.text.trim() !== "") {
    const qAuthor = parseJsonMap(quotedWrap?.author) ?? parseJsonMap(parseJsonMap(quotedWrap?.record)?.author);
    const qHandle = qAuthor && typeof qAuthor.handle === "string" ? `@${qAuthor.handle}` : "";
    const qLines = quotedRec.text
      .trim()
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
    text = `${text}\n\n${qHandle ? `> ${qHandle}\n` : ""}${qLines}`.trim();
  }

  const firstLine =
    text
      .split("\n")
      .find((l) => l.trim() !== "")
      ?.trim() ?? "";
  return {
    title: firstLine ? firstLine.slice(0, 120) : `${author} on Bluesky`,
    desc: text.slice(0, 400),
    site: "Bluesky",
    author,
    text: text.slice(0, FULL_CACHE_CHARS_MAX),
    images: images.slice(0, MAX_CACHED_PICTURES),
  };
}

async function extractRedditPost(url: URL, fetcher: Fetcher, timeoutMs: number): Promise<ExtractedSource | null> {
  const match = /^\/r\/([^/]+)\/comments\/([a-z0-9]+)/i.exec(url.pathname);
  const sub = match?.[1];
  const postId = match?.[2];
  if (!sub || !postId) return null;
  const jsonUrl = `https://www.reddit.com/r/${encodeURIComponent(sub)}/comments/${encodeURIComponent(postId)}.json?raw_json=1`;
  const raw = await fetchJsonSafe(fetcher, jsonUrl, timeoutMs);
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const listing = parseJsonMap(raw[0]);
  const data = listing ? parseJsonMap(listing.data) : null;
  const children = data && Array.isArray(data.children) ? data.children : [];
  const firstChild = parseJsonMap(children[0]);
  const post = firstChild ? parseJsonMap(firstChild.data) : null;
  if (!post) return null;
  const title = typeof post.title === "string" ? post.title.trim() : "";
  const selftext = typeof post.selftext === "string" ? post.selftext.trim() : "";
  const authorUser = typeof post.author === "string" && post.author !== "[deleted]" ? `u/${post.author}` : "";
  const site = `r/${sub}`;
  const images: { readonly url: string; readonly alt?: string }[] = [];
  if (typeof post.url_overridden_by_dest === "string" && /\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(post.url_overridden_by_dest)) {
    images.push({ url: post.url_overridden_by_dest });
  }
  const mediaMeta = parseJsonMap(post.media_metadata);
  if (mediaMeta) {
    for (const val of Object.values(mediaMeta)) {
      const item = parseJsonMap(val);
      const sObj = item ? parseJsonMap(item.s) : null;
      const u = sObj && typeof sObj.u === "string" ? decodeEntities(sObj.u) : "";
      if (/^https?:\/\//i.test(u) && !images.some((x) => x.url === u)) images.push({ url: u });
    }
  }
  const preview = parseJsonMap(post.preview);
  const pImages = preview && Array.isArray(preview.images) ? preview.images : [];
  for (const pi of pImages) {
    const src = parseJsonMap(parseJsonMap(pi)?.source);
    const u = src && typeof src.url === "string" ? decodeEntities(src.url) : "";
    if (/^https?:\/\//i.test(u) && !images.some((x) => x.url === u)) images.push({ url: u });
  }
  const combined = [title, selftext].filter(Boolean).join("\n\n").trim();
  return {
    ...(title ? { title: title.slice(0, 200) } : {}),
    desc: (selftext || title).slice(0, 400),
    site,
    ...(authorUser ? { author: authorUser } : {}),
    text: combined.slice(0, FULL_CACHE_CHARS_MAX),
    images: images.slice(0, MAX_CACHED_PICTURES),
  };
}

function parseTagAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const key = (m[1] ?? "").toLowerCase();
    if (!(key in out)) out[key] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
}

function extractJsonLdArticle(html: string): { readonly text?: string; readonly author?: string } {
  let bestText = "";
  let bestAuthor = "";
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1]?.trim();
    if (!body) continue;
    try {
      const parsed: unknown = JSON.parse(body);
      const queue: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length > 0) {
        const cur = parseJsonMap(queue.shift());
        if (!cur) continue;
        if (Array.isArray(cur["@graph"])) queue.push(...cur["@graph"]);
        if (typeof cur.articleBody === "string" && cur.articleBody.trim().length > bestText.length) {
          bestText = decodeEntities(cur.articleBody.trim());
        }
        if (!bestAuthor && cur.author !== undefined) {
          const auth = Array.isArray(cur.author) ? cur.author[0] : cur.author;
          if (typeof auth === "string") bestAuthor = auth.trim();
          else {
            const authMap = parseJsonMap(auth);
            if (authMap && typeof authMap.name === "string") bestAuthor = authMap.name.trim();
          }
        }
      }
    } catch {}
  }
  return {
    ...(bestText ? { text: bestText } : {}),
    ...(bestAuthor ? { author: bestAuthor } : {}),
  };
}

export function extractReadableWebpage(
  html: string,
  baseUrl: string,
  primaryImage: string,
): { readonly author?: string; readonly text: string; readonly images: readonly { readonly url: string; readonly alt?: string }[] } {
  const ld = extractJsonLdArticle(html);
  let metaAuthor = ld.author ?? "";
  if (!metaAuthor) {
    for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
      const a = parseTagAttrs(m[0]);
      const key = (a.name ?? a.property ?? "").toLowerCase();
      if ((key === "author" || key === "article:author" || key === "twitter:creator") && a.content?.trim()) {
        metaAuthor = decodeEntities(a.content.trim()).slice(0, 160);
        break;
      }
    }
  }

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|math|canvas|iframe|form|dialog)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const articleMatch =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(cleaned) ??
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleaned) ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(cleaned);

  let region = articleMatch?.[1] ?? cleaned;
  region = region.replace(/<(nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const images: { readonly url: string; readonly alt?: string }[] = [];
  const seenUrls = new Set<string>();
  const addImage = (rawSrc: string, rawAlt?: string): void => {
    if (!rawSrc || rawSrc.startsWith("data:") || /\.svg(?:\?|$)/i.test(rawSrc)) return;
    try {
      const resolved = new URL(decodeEntities(rawSrc), baseUrl);
      if ((resolved.protocol !== "http:" && resolved.protocol !== "https:") || resolved.toString().length > 2000) return;
      const href = resolved.toString();
      if (seenUrls.has(href)) return;
      seenUrls.add(href);
      const alt = rawAlt ? decodeEntities(rawAlt).trim().slice(0, 300) : "";
      images.push(alt ? { url: href, alt } : { url: href });
    } catch {}
  };

  if (primaryImage) addImage(primaryImage);
  for (const imgMatch of region.matchAll(/<img\b[^>]*>/gi)) {
    const attrs = parseTagAttrs(imgMatch[0]);
    const w = Number.parseInt(attrs.width ?? "", 10);
    const h = Number.parseInt(attrs.height ?? "", 10);
    if ((Number.isFinite(w) && w > 0 && w < 80) || (Number.isFinite(h) && h > 0 && h < 80)) continue;
    const src = attrs.src || attrs["data-src"] || "";
    if (src) addImage(src, attrs.alt);
    if (images.length >= MAX_CACHED_PICTURES) break;
  }

  const formatted = region
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => `\n\n\`\`\`\n${stripTagsToText(inner)}\n\`\`\`\n\n`)
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, (_m, inner: string) => `\n\n# ${stripTagsToText(inner)}\n\n`)
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, (_m, inner: string) => `\n\n## ${stripTagsToText(inner)}\n\n`)
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, (_m, inner: string) => `\n\n### ${stripTagsToText(inner)}\n\n`)
    .replace(/<h[4-6]\b[^>]*>([\s\S]*?)<\/h[4-6]>/gi, (_m, inner: string) => `\n\n#### ${stripTagsToText(inner)}\n\n`)
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
      const lines = stripTagsToText(inner)
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      return lines.length > 0 ? `\n\n${lines.map((l) => `> ${l}`).join("\n")}\n\n` : "\n";
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `\n- ${stripTagsToText(inner).replace(/\n+/g, " ")}`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|tr|table|ul|ol|dl|dd|dt|figure|figcaption)>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ");

  const domText = decodeEntities(formatted)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const chosenText = (ld.text && ld.text.length > domText.length * 1.1 ? ld.text : domText).slice(0, FULL_CACHE_CHARS_MAX);

  return {
    ...(metaAuthor ? { author: metaAuthor } : {}),
    text: chosenText,
    images: images.slice(0, MAX_CACHED_PICTURES),
  };
}

export function probeRasterDimensions(
  bytes: Uint8Array,
): { readonly mime: string; readonly width: number; readonly height: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = dv.getUint32(16, false);
    const height = dv.getUint32(20, false);
    if (width > 0 && height > 0) return { mime: "image/png", width, height };
  }

  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const width = (bytes[6] ?? 0) | ((bytes[7] ?? 0) << 8);
    const height = (bytes[8] ?? 0) | ((bytes[9] ?? 0) << 8);
    if (width > 0 && height > 0) return { mime: "image/gif", width, height };
  }

  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width = 1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16));
      const height = 1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16));
      return { mime: "image/webp", width, height };
    }
    if (chunk === "VP8 " && bytes.length >= 30) {
      const width = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
      const height = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
      if (width > 0 && height > 0) return { mime: "image/webp", width, height };
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      const b0 = bytes[21] ?? 0;
      const b1 = bytes[22] ?? 0;
      const b2 = bytes[23] ?? 0;
      const b3 = bytes[24] ?? 0;
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { mime: "image/webp", width, height };
    }
    return { mime: "image/webp", width: 1200, height: 630 };
  }

  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = bytes[offset + 1] ?? 0;
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        offset += 2;
        continue;
      }
      const segLen = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
      if (segLen < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
        const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
        if (width > 0 && height > 0) return { mime: "image/jpeg", width, height };
      }
      offset += 2 + segLen;
    }
    return { mime: "image/jpeg", width: 1200, height: 630 };
  }

  return null;
}

async function storePictures(
  candidates: readonly { readonly url: string; readonly alt?: string }[],
  prefetchedImage: Fetched | null,
  fetcher: Fetcher,
  store: MadeBlobs,
  now: () => number,
  timeoutMs: number,
): Promise<CachedPicture[]> {
  const out: CachedPicture[] = [];
  let totalBytes = 0;
  for (const cand of candidates.slice(0, MAX_CACHED_PICTURES)) {
    if (totalBytes >= MAX_TOTAL_PICTURE_BYTES) break;
    try {
      const fetched =
        prefetchedImage && prefetchedImage.url === cand.url
          ? prefetchedImage
          : await fetcher(cand.url, { maxBytes: MAX_SINGLE_PICTURE_BYTES, timeoutMs: Math.min(timeoutMs, 8_000) });
      if (fetched.bytes.byteLength === 0 || fetched.bytes.byteLength > MAX_SINGLE_PICTURE_BYTES) continue;
      if (totalBytes + fetched.bytes.byteLength > MAX_TOTAL_PICTURE_BYTES) continue;
      const probed = probeRasterDimensions(fetched.bytes);
      if (!probed) continue;
      if (probed.width < 48 || probed.height < 48) continue;
      totalBytes += fetched.bytes.byteLength;
      const ref = store.put(fetched.bytes, now());
      out.push({
        ref,
        mime: probed.mime,
        size: fetched.bytes.byteLength,
        width: probed.width,
        height: probed.height,
        ...(cand.alt ? { alt: cand.alt } : {}),
      });
    } catch {}
  }
  return out;
}

export async function enrichCachedCard(opts: {
  readonly targetUrl: string;
  readonly baseCard: Card;
  readonly fetchedPage: Fetched | null;
  readonly decodedHtml: string | null;
  readonly fetcher: Fetcher;
  readonly store?: MadeBlobs;
  readonly now: () => number;
  readonly timeoutMs: number;
}): Promise<Card> {
  const { targetUrl, baseCard, fetchedPage, decodedHtml, fetcher, store, now, timeoutMs } = opts;
  if (isLinkOnlySocialUrl(targetUrl)) return baseCard;

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(baseCard.url || targetUrl);
  } catch {
    return baseCard;
  }
  const host = parsedUrl.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");

  let extracted: ExtractedSource | null = null;
  if (host === "x.com" || host === "twitter.com") {
    extracted = await extractXPost(parsedUrl, fetcher, timeoutMs);
  } else if (host === "bsky.app") {
    extracted = await extractBlueskyPost(parsedUrl, fetcher, timeoutMs);
  } else if (host === "reddit.com" || host.endsWith(".reddit.com")) {
    extracted = await extractRedditPost(parsedUrl, fetcher, timeoutMs);
  }

  if (!extracted && baseCard.kind === "image" && fetchedPage) {
    const pictures = store ? await storePictures([{ url: fetchedPage.url }], fetchedPage, fetcher, store, now, timeoutMs) : [];
    return {
      ...baseCard,
      ...(pictures.length > 0 ? { pictures } : {}),
    };
  }

  if (!extracted && decodedHtml !== null) {
    const readable = extractReadableWebpage(decodedHtml, baseCard.url, baseCard.image);
    extracted = {
      ...(readable.author ? { author: readable.author } : {}),
      text: readable.text,
      images: readable.images,
    };
  }

  if (!extracted) return baseCard;

  const title = (extracted.title && extracted.title.trim() !== "" ? extracted.title : baseCard.title).slice(0, 200);
  const desc = (baseCard.desc || extracted.desc || extracted.text.slice(0, 400)).slice(0, 400);
  const site = (extracted.site || baseCard.site).slice(0, 80);
  const image = baseCard.image || extracted.images[0]?.url || "";
  const fullText = extracted.text.trim().slice(0, FULL_CACHE_CHARS_MAX);
  const inlineText = fullText.slice(0, INLINE_TEXT_MAX);

  let cache: CachedPack | undefined;
  let pictures: CachedPicture[] = [];

  if (store) {
    if (fullText !== "") {
      const payload = JSON.stringify({
        v: 1,
        url: baseCard.url,
        title,
        site,
        ...(extracted.author ? { author: extracted.author } : {}),
        text: fullText,
      });
      const packBytes = new TextEncoder().encode(payload);
      const ref = store.put(packBytes, now());
      cache = {
        ref,
        mime: "application/json",
        size: packBytes.byteLength,
        chars: [...fullText].length,
      };
    }
    if (extracted.images.length > 0) {
      pictures = await storePictures(extracted.images, null, fetcher, store, now, timeoutMs);
    }
  }

  return {
    url: baseCard.url,
    kind: baseCard.kind,
    title,
    desc,
    site,
    image,
    ...(extracted.author ? { author: extracted.author } : {}),
    ...(inlineText ? { text: inlineText } : {}),
    ...(cache ? { cache } : {}),
    ...(pictures.length > 0 ? { pictures } : {}),
  };
}
