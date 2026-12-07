import { type DeckChapter, newKey } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";
import { type ArticleBlock, type MediaAttachment, mediaForPlatform, type PostDraft, type ThreadSegment } from "./model.ts";
import { measureBlueskyPost, measureFarcasterCast, measureThreadsPost, measureXPost, splitIntoXThread } from "./x-text.ts";

const X_LONG_POST_MAX = 25_000;
const INS_CAPTION_MAX = 2_200;
const FB_POST_MAX = 20_000;
const BSKY_SEG_MAX = 290;
const THREADS_SEG_MAX = 480;
const FARCASTER_BYTE_MAX = 960;

function escHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function cleanLine(raw: string | undefined): string {
  return (raw ?? "").replace(/\r\n/g, "\n").trim();
}

function deriveLeadFromChapters(chapters: readonly DeckChapter[], fallback?: string): string {
  const explicit = cleanLine(fallback);
  if (explicit) return explicit.slice(0, 600);
  const firstPara = chapters[0]?.paragraphs[0]?.trim() ?? "";
  if (chapters.length > 1 && firstPara.length > 0 && firstPara.length <= 240) {
    return firstPara;
  }
  return "";
}

export function draftHasArticleContent(draft: Pick<PostDraft, "format" | "title" | "lead" | "blocks" | "segments">): boolean {
  if (draft.format !== "article") {
    return draft.segments.some((s) => s.text.trim().length > 0 || s.media.length > 0);
  }
  if (cleanLine(draft.title).length > 0 || cleanLine(draft.lead).length > 0) return true;
  for (const b of draft.blocks ?? []) {
    if (cleanLine(b.text).length > 0 || b.media !== undefined) return true;
  }
  return draft.segments.some((s) => s.text.trim().length > 0 || s.media.length > 0);
}

export function deckChaptersToArticle(input: {
  readonly title: string;
  readonly lead?: string;
  readonly chapters: readonly DeckChapter[];
  readonly slidesByPage?: ReadonlyMap<number, MediaAttachment>;
  readonly coverMedia?: MediaAttachment;
  readonly now: number;
}): { readonly title: string; readonly lead: string; readonly blocks: ArticleBlock[] } {
  const title = cleanLine(input.title) || "Untitled";
  const lead = deriveLeadFromChapters(input.chapters, input.lead);
  const blocks: ArticleBlock[] = [];
  let seq = 1;
  const nextId = (prefix: string): string => newKey(input.now + seq++, prefix);
  let attachedAnySlide = false;

  for (let i = 0; i < input.chapters.length; i++) {
    const ch = input.chapters[i];
    if (!ch) continue;
    const heading = cleanLine(ch.heading);
    if (heading && (input.chapters.length > 1 || heading.toLowerCase() !== title.toLowerCase())) {
      blocks.push({
        id: nextId("bh"),
        kind: "heading",
        text: heading,
        slide: ch.slide,
        timeLabel: ch.timeLabel,
      });
    }

    const slideMedia = input.slidesByPage?.get(ch.slide) ?? (i === 0 && !attachedAnySlide ? input.coverMedia : undefined);
    if (slideMedia) {
      attachedAnySlide = true;
      blocks.push({
        id: nextId("bi"),
        kind: "image",
        media: slideMedia,
        caption: heading || title,
        slide: ch.slide,
        timeLabel: ch.timeLabel,
      });
    }

    for (let pIdx = 0; pIdx < ch.paragraphs.length; pIdx++) {
      const pText = cleanLine(ch.paragraphs[pIdx]);
      if (!pText) continue;
      if (i === 0 && pIdx === 0 && pText === lead && ch.paragraphs.length > 1) continue;
      blocks.push({
        id: nextId("bp"),
        kind: "paragraph",
        text: pText,
        slide: ch.slide,
        timeLabel: ch.timeLabel,
      });
    }

    const quote = cleanLine(ch.quote);
    if (quote && !ch.paragraphs.some((p) => cleanLine(p) === quote)) {
      blocks.push({
        id: nextId("bq"),
        kind: "quote",
        text: quote,
        slide: ch.slide,
        timeLabel: ch.timeLabel,
      });
    }
  }

  if (blocks.length === 0) {
    if (input.coverMedia) {
      blocks.push({
        id: nextId("bi"),
        kind: "image",
        media: input.coverMedia,
        caption: title,
        slide: 1,
      });
    }
    blocks.push({
      id: nextId("bp"),
      kind: "paragraph",
      text: lead || title,
      slide: 1,
    });
  }

  return { title, lead, blocks: blocks.slice(0, 120) };
}

export function deckChaptersToThreadSegments(input: {
  readonly title: string;
  readonly lead?: string;
  readonly chapters: readonly DeckChapter[];
  readonly slidesByPage?: ReadonlyMap<number, MediaAttachment>;
  readonly coverMedia?: MediaAttachment;
  readonly now: number;
}): ThreadSegment[] {
  const art = deckChaptersToArticle(input);
  return articleToThreadSegments({ ...art, segments: [] }, input.now);
}

export function threadSegmentsToArticle(
  draft: Pick<PostDraft, "segments" | "tag" | "title" | "lead" | "blocks">,
  now: number,
): { readonly title: string; readonly lead: string; readonly blocks: ArticleBlock[] } {
  if (draft.blocks && draft.blocks.length > 0) {
    return {
      title: cleanLine(draft.title),
      lead: cleanLine(draft.lead),
      blocks: [...draft.blocks],
    };
  }
  const nonEmpty = draft.segments.filter((s) => cleanLine(s.text).length > 0 || s.media.length > 0);
  const firstLines = cleanLine(nonEmpty[0]?.text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  let title = cleanLine(draft.title) || cleanLine(draft.tag);
  let firstBodyLines = firstLines;
  if (!title && firstLines[0] && firstLines[0].length <= 72 && (firstLines.length > 1 || nonEmpty.length > 1)) {
    title = firstLines[0];
    firstBodyLines = firstLines.slice(1);
  }
  const blocks: ArticleBlock[] = [];
  let seq = 1;
  const nextId = (prefix: string): string => newKey(now + seq++, prefix);

  for (let i = 0; i < nonEmpty.length; i++) {
    const seg = nonEmpty[i];
    if (!seg) continue;
    for (const m of seg.media) {
      blocks.push({
        id: nextId("bi"),
        kind: "image",
        media: m,
        ...(m.alt ? { caption: m.alt } : {}),
      });
    }
    const rawParas = (i === 0 ? firstBodyLines.join("\n") : seg.text)
      .split(/\n{2,}/)
      .map((x) => x.trim())
      .filter(Boolean);
    for (const p of rawParas) {
      const quoted = /^「([\s\S]+)」$/.exec(p) ?? /^“([\s\S]+)”$/.exec(p);
      if (quoted?.[1]) {
        blocks.push({ id: nextId("bq"), kind: "quote", text: quoted[1].trim() });
      } else {
        blocks.push({ id: nextId("bp"), kind: "paragraph", text: p });
      }
    }
  }

  if (blocks.length === 0) {
    blocks.push({ id: nextId("bp"), kind: "paragraph", text: "" });
  }
  return { title, lead: cleanLine(draft.lead), blocks };
}

export function articleToLongPostText(draft: Pick<PostDraft, "title" | "lead" | "blocks" | "segments">): {
  readonly text: string;
  readonly media: readonly MediaAttachment[];
} {
  const parts: string[] = [];
  const media: MediaAttachment[] = [];
  const seenCids = new Set<string>();

  const pushMedia = (m: MediaAttachment | undefined): void => {
    if (!m || !m.cid || seenCids.has(m.cid)) return;
    seenCids.add(m.cid);
    media.push(m);
  };

  const title = cleanLine(draft.title);
  const lead = cleanLine(draft.lead);
  if (title) parts.push(title);
  if (lead && lead !== title) parts.push(lead);

  const blocks = draft.blocks ?? [];
  if (blocks.length > 0) {
    for (const b of blocks) {
      if (b.kind === "image") {
        pushMedia(b.media);
        continue;
      }
      const txt = cleanLine(b.text);
      if (!txt) continue;
      if (b.kind === "heading") {
        parts.push(`▎${txt}`);
      } else if (b.kind === "quote") {
        parts.push(`「${txt.replace(/^[「“"]+|[」”"]+$/g, "")}」`);
      } else {
        parts.push(txt);
      }
    }
  } else {
    for (const seg of draft.segments) {
      const txt = cleanLine(seg.text);
      if (txt) parts.push(txt);
      for (const m of seg.media) pushMedia(m);
    }
  }

  return {
    text: parts.join("\n\n").slice(0, X_LONG_POST_MAX),
    media,
  };
}

interface ChapterGroup {
  readonly heading?: string;
  readonly texts: string[];
  readonly media: MediaAttachment[];
}

function groupArticleBlocks(draft: Pick<PostDraft, "title" | "lead" | "blocks" | "segments">): ChapterGroup[] {
  const blocks = draft.blocks ?? [];
  if (blocks.length === 0) {
    return draft.segments
      .filter((s) => cleanLine(s.text).length > 0 || s.media.length > 0)
      .map((s) => ({ texts: [cleanLine(s.text)].filter(Boolean), media: [...s.media] }));
  }

  const groups: ChapterGroup[] = [];
  const title = cleanLine(draft.title);
  const lead = cleanLine(draft.lead);
  let current: ChapterGroup = {
    ...(title ? { heading: title } : {}),
    texts: lead ? [lead] : [],
    media: [],
  };

  const flush = (): void => {
    if (current.heading || current.texts.length > 0 || current.media.length > 0) {
      groups.push(current);
    }
  };

  for (const b of blocks) {
    if (b.kind === "heading") {
      const h = cleanLine(b.text);
      if (!h) continue;
      if (current.texts.length > 0 || current.media.length > 0 || (current.heading && current.heading !== title)) {
        flush();
        current = { heading: h, texts: [], media: [] };
      } else {
        current = {
          heading: current.heading ? `${current.heading}\n${h}` : h,
          texts: current.texts,
          media: current.media,
        };
      }
      continue;
    }
    if (b.kind === "image") {
      if (b.media) current.media.push(b.media);
      continue;
    }
    const t = cleanLine(b.text);
    if (!t) continue;
    current.texts.push(b.kind === "quote" ? `「${t.replace(/^[「“"]+|[」”"]+$/g, "")}」` : t);
  }
  flush();
  return groups;
}

export function articleToThreadSegments(draft: Pick<PostDraft, "title" | "lead" | "blocks" | "segments">, now: number): ThreadSegment[] {
  const groups = groupArticleBlocks(draft);
  const out: ThreadSegment[] = [];
  let seq = 1;

  for (const g of groups) {
    if (out.length >= 25) break;
    const combined = [g.heading, ...g.texts].filter(Boolean).join("\n\n").trim();
    const chunks = combined ? splitIntoXThread(combined, 268) : [""];
    for (let i = 0; i < chunks.length && out.length < 25; i++) {
      const chunkText = chunks[i] ?? "";
      const chunkMedia = i === 0 ? g.media.slice(0, 4) : [];
      if (!chunkText && chunkMedia.length === 0) continue;
      out.push({
        id: newKey(now + seq++, `aseg${seq}`),
        text: chunkText,
        media: chunkMedia,
      });
    }
  }

  if (out.length === 0) {
    out.push({ id: newKey(now, "aseg0"), text: "", media: [] });
  }
  return out.slice(0, 25);
}

function splitForPlatformLimit(text: string, fits: (candidate: string) => boolean, approxChars: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (fits(clean)) return [clean];

  const paras = clean
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  let cur = "";

  const pushSentencePieces = (piece: string): void => {
    const sentences = piece.match(/[^。！？.!?\n]+[。！？.!?]?/g) ?? [piece];
    for (const s of sentences) {
      const st = s.trim();
      if (!st) continue;
      const cand = cur ? `${cur}\n${st}` : st;
      if (fits(cand)) {
        cur = cand;
        continue;
      }
      if (cur) {
        out.push(cur);
        cur = "";
      }
      if (fits(st)) {
        cur = st;
        continue;
      }
      let buf = "";
      for (const ch of st) {
        const next = buf + ch;
        if (!fits(next) && buf) {
          out.push(buf);
          buf = ch;
        } else if (next.length >= approxChars && !fits(next)) {
          out.push(buf);
          buf = ch;
        } else {
          buf = next;
        }
      }
      if (buf) cur = buf;
    }
  };

  for (const p of paras) {
    const cand = cur ? `${cur}\n\n${p}` : p;
    if (fits(cand)) {
      cur = cand;
    } else {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      if (fits(p)) {
        cur = p;
      } else {
        pushSentencePieces(p);
      }
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function articleToPlatformPosts(
  draft: PostDraft,
  platform: SocialPlatform,
): { readonly text: string; readonly media?: readonly { readonly cid: string; readonly mime: string; readonly alt?: string }[] }[] {
  const mapMedia = (list: readonly MediaAttachment[], max: number) => {
    const sliced = list.slice(0, max).map((m) => {
      const resolved = mediaForPlatform(m, platform);
      return { cid: resolved.cid, mime: resolved.mime, ...(m.alt ? { alt: m.alt } : {}) };
    });
    return sliced.length > 0 ? { media: sliced } : {};
  };

  const long = articleToLongPostText(draft);

  if (platform === "x") {
    return [{ text: long.text.slice(0, X_LONG_POST_MAX), ...mapMedia(long.media, 4) }];
  }

  if (platform === "fb") {
    return [{ text: long.text.slice(0, FB_POST_MAX), ...mapMedia(long.media, 10) }];
  }

  if (platform === "ins") {
    const caption = (draft.caption.trim() || long.text).slice(0, INS_CAPTION_MAX);
    return [{ text: caption, ...mapMedia(long.media, 10) }];
  }

  const fits =
    platform === "bsky"
      ? (t: string) => !measureBlueskyPost(t).over && [...t].length <= BSKY_SEG_MAX
      : platform === "threads"
        ? (t: string) => !measureThreadsPost(t).over && [...t].length <= THREADS_SEG_MAX
        : (t: string) => !measureFarcasterCast(t).over && new TextEncoder().encode(t).byteLength <= FARCASTER_BYTE_MAX;
  const approx = platform === "bsky" ? BSKY_SEG_MAX : platform === "threads" ? THREADS_SEG_MAX : 320;
  const maxMedia = platform === "farcaster" ? 2 : 4;

  const groups = groupArticleBlocks(draft);
  const posts: {
    readonly text: string;
    readonly media?: readonly { readonly cid: string; readonly mime: string; readonly alt?: string }[];
  }[] = [];

  for (const g of groups) {
    if (posts.length >= 25) break;
    const combined = [g.heading, ...g.texts].filter(Boolean).join("\n\n").trim();
    const chunks = combined ? splitForPlatformLimit(combined, fits, approx) : [""];
    for (let i = 0; i < chunks.length && posts.length < 25; i++) {
      const text = chunks[i] ?? "";
      const media = i === 0 ? g.media : [];
      if (!text && media.length === 0) continue;
      posts.push({ text, ...mapMedia(media, maxMedia) });
    }
  }

  return posts;
}

export function isXLongPostTierRejection(message: string): boolean {
  const lower = message.toLowerCase();
  if (lower === "offline" || lower === "timeout") return false;
  return /280|character|length|too long|long post|premium|not permitted|forbidden|400|403/.test(lower);
}

export function articleToXFallbackPosts(
  draft: PostDraft,
  now: number,
  formatX: (texts: readonly string[]) => readonly string[],
): { readonly text: string; readonly media?: readonly { readonly cid: string; readonly mime: string; readonly alt?: string }[] }[] {
  const segs = articleToThreadSegments(draft, now);
  const formatted = formatX(segs.map((s) => s.text));
  return segs.map((s, idx) => {
    const candidate = formatted[idx] ?? s.text;
    const text = measureXPost(candidate).over ? s.text : candidate;
    const media = s.media.slice(0, 4).map((m) => {
      const resolved = mediaForPlatform(m, "x");
      return { cid: resolved.cid, mime: resolved.mime, ...(m.alt ? { alt: m.alt } : {}) };
    });
    return {
      text,
      ...(media.length > 0 ? { media } : {}),
    };
  });
}

export function articleToRichHtml(
  draft: Pick<PostDraft, "title" | "lead" | "blocks" | "segments">,
  resolveMediaUrl?: (media: MediaAttachment) => string | undefined,
): { readonly html: string; readonly markdown: string; readonly plainText: string } {
  const htmlParts: string[] = ["<article>"];
  const mdParts: string[] = [];
  const title = cleanLine(draft.title);
  const lead = cleanLine(draft.lead);

  if (title) {
    htmlParts.push(`<h1>${escHtml(title)}</h1>`);
    mdParts.push(`# ${title}`);
  }
  if (lead && lead !== title) {
    htmlParts.push(`<p><em>${escHtml(lead)}</em></p>`);
    mdParts.push(`_${lead}_`);
  }

  const blocks = draft.blocks && draft.blocks.length > 0 ? draft.blocks : threadSegmentsToArticle({ ...draft, tag: "" }, 0).blocks;
  for (const b of blocks) {
    if (b.kind === "image" && b.media) {
      const url = resolveMediaUrl?.(b.media);
      const alt = cleanLine(b.caption ?? b.media.alt ?? title);
      if (url) {
        const capHtml = b.caption ? `<figcaption>${escHtml(cleanLine(b.caption))}</figcaption>` : "";
        htmlParts.push(`<figure><img src="${escHtml(url)}" alt="${escHtml(alt)}" />${capHtml}</figure>`);
        mdParts.push(`![${alt}](${url})`);
      }
      continue;
    }
    const txt = cleanLine(b.text);
    if (!txt) continue;
    if (b.kind === "heading") {
      htmlParts.push(`<h2>${escHtml(txt)}</h2>`);
      mdParts.push(`## ${txt}`);
    } else if (b.kind === "quote") {
      const cleanQuote = txt.replace(/^[「“"]+|[」”"]+$/g, "");
      htmlParts.push(`<blockquote><p>${escHtml(cleanQuote)}</p></blockquote>`);
      mdParts.push(`> ${cleanQuote}`);
    } else {
      const linesHtml = txt.split("\n").map(escHtml).join("<br />");
      htmlParts.push(`<p>${linesHtml}</p>`);
      mdParts.push(txt);
    }
  }

  htmlParts.push("</article>");
  return {
    html: htmlParts.join("\n"),
    markdown: mdParts.join("\n\n"),
    plainText: articleToLongPostText(draft).text,
  };
}
