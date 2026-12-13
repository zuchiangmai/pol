import { type DeckChapter, newKey } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";
import {
  ARTICLE_BLOCK_LIMIT,
  type ArticleBlock,
  articleParts,
  type MediaAttachment,
  mediaForPlatform,
  type PostDraft,
  type ThreadSegment,
} from "./model.ts";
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
  return (raw ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/([.!?])([A-Z])/g, "$1 $2")
    .trim();
}

function normCompare(raw: string | undefined): string {
  return cleanLine(raw)
    .toLowerCase()
    .replace(/[。！？!?；;，,、：:.\s—–-]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveLeadFromChapters(title: string, chapters: readonly DeckChapter[], fallback?: string): string {
  const explicit = cleanLine(fallback);
  if (!explicit) return "";
  const normLead = normCompare(explicit);
  if (!normLead || normLead === normCompare(title)) return "";
  for (const ch of chapters) {
    for (const p of ch.paragraphs) {
      const normP = normCompare(p);
      if (normP && (normP === normLead || normP.startsWith(normLead) || normLead.startsWith(normP))) {
        return "";
      }
    }
    if (ch.quote && normCompare(ch.quote) === normLead) return "";
  }
  return explicit.slice(0, 600);
}

function isDistinctChapterHeading(heading: string, title: string, paragraphs: readonly string[]): boolean {
  const normH = normCompare(heading);
  if (!normH || normH === normCompare(title) || /^slide\s+\d+$/i.test(heading.trim())) return false;
  const firstPara = normCompare(paragraphs[0] ?? "");
  if (firstPara?.startsWith(normH)) return false;
  return true;
}

export function draftHasArticleContent(draft: Pick<PostDraft, "format" | "title" | "lead" | "blocks" | "segments">): boolean {
  if (draft.format !== "article") {
    return draft.segments.some((s) => s.text.trim().length > 0 || s.media.length > 0);
  }
  if (cleanLine(draft.title).length > 0 || cleanLine(draft.lead).length > 0) return true;
  for (const b of draft.blocks ?? []) {
    if (b.kind === "divider") return true;
    if (cleanLine(b.text).length > 0 || b.media !== undefined || (b.gallery?.length ?? 0) > 0) return true;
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
  const lead = deriveLeadFromChapters(title, input.chapters, input.lead);
  const blocks: ArticleBlock[] = [];
  let seq = 1;
  const nextId = (prefix: string): string => newKey(input.now + seq++, prefix);
  let attachedAnySlide = false;
  const attachedSlides = new Set<number>();

  for (let i = 0; i < input.chapters.length; i++) {
    const ch = input.chapters[i];
    if (!ch) continue;
    const heading = cleanLine(ch.heading);
    const keepHeading = isDistinctChapterHeading(heading, title, ch.paragraphs);
    if (keepHeading) {
      blocks.push({
        id: nextId("bh"),
        kind: "heading",
        text: heading,
        slide: ch.slide,
        timeLabel: ch.timeLabel,
      });
    }

    const slideMedia = !attachedSlides.has(ch.slide)
      ? (input.slidesByPage?.get(ch.slide) ?? (i === 0 && !attachedAnySlide ? input.coverMedia : undefined))
      : undefined;
    if (slideMedia) {
      attachedAnySlide = true;
      attachedSlides.add(ch.slide);
      blocks.push({
        id: nextId("bi"),
        kind: "image",
        media: slideMedia,
        caption: "",
        slide: ch.slide,
        timeLabel: ch.timeLabel,
      });
    }

    const sectionParas: string[] = [];
    for (let pIdx = 0; pIdx < ch.paragraphs.length; pIdx++) {
      const pText = cleanLine(ch.paragraphs[pIdx]);
      if (!pText) continue;
      if (i === 0 && pIdx === 0 && lead && normCompare(pText) === normCompare(lead) && ch.paragraphs.length > 1) continue;
      sectionParas.push(pText);
    }
    if (sectionParas.length > 0) {
      blocks.push({
        id: nextId("bp"),
        kind: "paragraph",
        text: sectionParas.join("\n\n"),
        slide: ch.slide,
        timeLabel: ch.timeLabel,
      });
    }

    const quote = cleanLine(ch.quote);
    if (quote && !ch.paragraphs.some((p) => normCompare(p) === normCompare(quote))) {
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

  return { title, lead, blocks: blocks.slice(0, ARTICLE_BLOCK_LIMIT) };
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
    if (!m?.cid || seenCids.has(m.cid)) return;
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
      if (b.kind === "divider") continue;
      if (b.kind === "image") {
        pushMedia(b.media);
        for (const gm of b.gallery ?? []) pushMedia(gm);
        continue;
      }
      const txt = cleanLine(b.text);
      if (!txt) continue;
      if (b.kind === "heading") {
        parts.push(`▎${txt}`);
      } else if (b.kind === "quote") {
        const q = `「${txt.replace(/^[「“"]+|[」”"]+$/g, "")}」`;
        const cite = cleanLine(b.cite);
        parts.push(cite ? `${q} — ${cite}` : q);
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
    text: parts.join("\n\n"),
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
    if (b.kind === "divider") continue;
    if (b.kind === "image") {
      if (b.media) current.media.push(b.media);
      for (const gm of b.gallery ?? []) current.media.push(gm);
      continue;
    }
    const t = cleanLine(b.text);
    if (!t) continue;
    if (b.kind === "quote") {
      const q = `「${t.replace(/^[「“"]+|[」”"]+$/g, "")}」`;
      const cite = cleanLine(b.cite);
      current.texts.push(cite ? `${q} — ${cite}` : q);
    } else {
      current.texts.push(t);
    }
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

interface RichHtmlExportOptions {
  readonly mode?: "web-html" | "x-articles";
}

export function articleToRichHtml(
  draft: Pick<PostDraft, "title" | "lead" | "blocks" | "segments">,
  resolveMediaUrl?: (media: MediaAttachment) => string | undefined,
  opts?: RichHtmlExportOptions,
): { readonly html: string; readonly markdown: string; readonly plainText: string } {
  const mode = opts?.mode ?? "web-html";
  const htmlParts: string[] = [];
  const mdParts: string[] = [];
  const plainParts: string[] = [];
  const title = cleanLine(draft.title);
  const lead = cleanLine(draft.lead);

  if (title && mode !== "x-articles") {
    htmlParts.push(`<h1>${escHtml(title)}</h1>`);
    mdParts.push(`# ${title}`);
    plainParts.push(title);
  }
  if (lead && normCompare(lead) !== normCompare(title)) {
    htmlParts.push(`<p><em>${escHtml(lead)}</em></p>`);
    mdParts.push(`_${lead}_`);
    plainParts.push(lead);
  }

  const blocks = draft.blocks && draft.blocks.length > 0 ? draft.blocks : threadSegmentsToArticle({ ...draft, tag: "" }, 0).blocks;
  for (const b of articleParts(blocks).body) {
    if (b.kind === "divider") {
      htmlParts.push("<hr />");
      mdParts.push("---");
      continue;
    }
    if (b.kind === "image" && (b.media || (b.gallery?.length ?? 0) > 0)) {
      const cleanCap = cleanLine(b.caption);
      const allMedia = [...(b.media ? [b.media] : []), ...(b.gallery ?? [])];
      if (mode === "x-articles") {
        if (cleanCap) {
          htmlParts.push(`<p><em>${escHtml(cleanCap)}</em></p>`);
          mdParts.push(`_${cleanCap}_`);
          plainParts.push(cleanCap);
        }
        continue;
      }
      const imgTags: string[] = [];
      for (const itemMedia of allMedia) {
        const url = resolveMediaUrl?.(itemMedia);
        const alt = cleanCap || cleanLine(itemMedia.alt ?? title);
        if (url && !url.startsWith("blob:")) {
          imgTags.push(`<img src="${escHtml(url)}" alt="${escHtml(alt)}" />`);
          mdParts.push(`![${alt}](${url})`);
        }
      }
      if (imgTags.length > 0) {
        const capHtml = cleanCap ? `<figcaption>${escHtml(cleanCap)}</figcaption>` : "";
        htmlParts.push(`<figure>${imgTags.join("")}${capHtml}</figure>`);
      }
      continue;
    }
    const txt = cleanLine(b.text);
    if (!txt && !b.html) continue;
    if (b.kind === "heading") {
      const tag = b.level === 3 ? "h3" : "h2";
      const hashes = b.level === 3 ? "###" : "##";
      htmlParts.push(`<${tag}>${b.html || escHtml(txt)}</${tag}>`);
      mdParts.push(`${hashes} ${txt}`);
      plainParts.push(`▎${txt}`);
    } else if (b.kind === "quote") {
      const cleanQuote = txt.replace(/^[「“"]+|[」”"]+$/g, "");
      const cleanCite = cleanLine(b.cite);
      const citeHtml = cleanCite ? `<cite>${escHtml(cleanCite)}</cite>` : "";
      htmlParts.push(`<blockquote><p>${b.html || escHtml(cleanQuote)}</p>${citeHtml}</blockquote>`);
      mdParts.push(cleanCite ? `> ${cleanQuote}\n> — ${cleanCite}` : `> ${cleanQuote}`);
      plainParts.push(cleanCite ? `「${cleanQuote}」 — ${cleanCite}` : `「${cleanQuote}」`);
    } else if (b.html && /^<(?:ul|ol)\b/i.test(b.html.trim())) {
      htmlParts.push(b.html);
      mdParts.push(txt);
      plainParts.push(txt);
    } else if (b.html) {
      htmlParts.push(`<p>${b.html}</p>`);
      mdParts.push(txt);
      plainParts.push(txt);
    } else {
      const subParas = txt
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
      for (const sp of subParas) {
        const linesHtml = sp.split("\n").map(escHtml).join("<br />");
        htmlParts.push(`<p>${linesHtml}</p>`);
        mdParts.push(sp);
        plainParts.push(sp);
      }
    }
  }

  return {
    html: htmlParts.join("\n"),
    markdown: mdParts.join("\n\n"),
    plainText: mode === "x-articles" ? plainParts.join("\n\n") : articleToLongPostText(draft).text,
  };
}

interface XArticlePayloadBlock {
  kind: "heading" | "paragraph" | "quote" | "image";
  text?: string;
  html?: string;
  media?: { cid: string; mime: string; alt?: string };
  caption?: string;
}

export function articleToXArticlePayload(
  draft: Pick<PostDraft, "title" | "lead" | "blocks" | "segments">,
  opts?: { readonly draftOnly?: boolean },
): {
  article: {
    title: string;
    lead?: string;
    blocks: XArticlePayloadBlock[];
    draftOnly?: boolean;
  };
  media: { cid: string; mime: string; alt?: string }[];
} {
  const converted =
    draft.blocks && draft.blocks.length > 0
      ? { title: cleanLine(draft.title), lead: cleanLine(draft.lead), blocks: draft.blocks }
      : threadSegmentsToArticle({ ...draft, tag: "" }, 0);

  const firstTextLine =
    converted.blocks
      .find((b) => b.kind !== "image" && cleanLine(b.text).length > 0)
      ?.text?.split("\n")[0]
      ?.trim() ?? "";
  const title = (converted.title || converted.lead || firstTextLine || "Untitled").slice(0, 250);
  const lead = converted.lead && normCompare(converted.lead) !== normCompare(title) ? converted.lead : "";

  const outBlocks: XArticlePayloadBlock[] = [];
  const mediaList: { readonly cid: string; readonly mime: string; readonly alt?: string }[] = [];
  const seenCids = new Set<string>();

  const { cover, ordered } = articleParts(converted.blocks);
  for (const b of ordered) {
    if (b.kind === "divider") continue;
    if (b.kind === "image" && (b.media || (b.gallery?.length ?? 0) > 0)) {
      const allMedia = [...(b.media ? [b.media] : []), ...(b.gallery ?? [])];
      const cleanCap = cleanLine(b.caption);
      for (const itemMedia of allMedia) {
        const resolved = mediaForPlatform(itemMedia, "x");
        if (!resolved.cid) continue;
        const alt = cleanCap || cleanLine(itemMedia.alt);
        const mediaEntry = {
          cid: resolved.cid,
          mime: resolved.mime,
          ...(alt ? { alt: alt.slice(0, 1000) } : {}),
        };
        if (!seenCids.has(mediaEntry.cid)) {
          seenCids.add(mediaEntry.cid);
          mediaList.push(mediaEntry);
        }
        outBlocks.push({
          kind: "image",
          media: mediaEntry,
          ...(b !== cover && cleanCap && itemMedia === allMedia.at(-1) ? { caption: cleanCap.slice(0, 1000) } : {}),
        });
      }
      continue;
    }
    const txt = cleanLine(b.text);
    if (!txt) continue;
    const cleanCite = cleanLine(b.cite);
    const rawHtml = b.html?.trim();
    const richHtml = rawHtml ? (b.kind === "quote" && cleanCite ? `${rawHtml}<br />— ${escHtml(cleanCite)}` : rawHtml) : undefined;
    outBlocks.push({
      kind: b.kind === "heading" ? "heading" : b.kind === "quote" ? "quote" : "paragraph",
      text: b.kind === "quote" && cleanCite ? `${txt}\n— ${cleanCite}` : txt,
      ...(richHtml ? { html: richHtml } : {}),
    });
  }

  if (outBlocks.length === 0) {
    outBlocks.push({ kind: "paragraph", text: title });
  }

  return {
    article: {
      title,
      ...(lead ? { lead } : {}),
      blocks: outBlocks,
      ...(opts?.draftOnly ? { draftOnly: true } : {}),
    },
    media: mediaList,
  };
}

const ALLOWED_EDITORIAL_TAGS = /^(?:strong|b|em|i|code|a|br|ul|ol|li|p)$/i;

function sanitizeEditorialHtml(raw: string): string {
  return raw
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\/?([a-z0-9-]+)([^>]*)>/gi, (full, tag: string, attrs: string) => {
      if (!ALLOWED_EDITORIAL_TAGS.test(tag)) return "";
      const name = tag.toLowerCase();
      if (full.startsWith("</")) return `</${name}>`;
      if (name !== "a") return `<${name}>`;
      const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
      if (!/^(?:https?:\/\/|mailto:|\/)/i.test(href)) return "";
      return `<a href="${escHtml(href)}">`;
    });
}

function stripHtmlToPlain(html: string): string {
  return html
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

function markdownInlineToRich(raw: string): { readonly text: string; readonly html: string; readonly hasRich: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { text: "", html: "", hasRich: false };
  if (/<(?:strong|b|em|i|code|a|ul|ol|li)\b/i.test(trimmed)) {
    const cleanHtml = sanitizeEditorialHtml(trimmed);
    return { text: stripHtmlToPlain(cleanHtml) || trimmed, html: cleanHtml, hasRich: true };
  }
  let hasRich = false;
  let plain = trimmed;
  plain = plain
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1");

  let html = escHtml(trimmed);
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g, (_m, label: string, url: string) => {
    hasRich = true;
    return `<a href="${url}">${label}</a>`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, (_m, inner: string) => {
    hasRich = true;
    return `<strong>${inner}</strong>`;
  });
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, (_m, pre: string, inner: string) => {
    hasRich = true;
    return `${pre}<em>${inner}</em>`;
  });
  html = html.replace(/`([^`]+)`/g, (_m, inner: string) => {
    hasRich = true;
    return `<code>${inner}</code>`;
  });
  return { text: plain.trim(), html, hasRich };
}

function splitMarkdownParagraphAndLists(rawText: string): Array<{ readonly text: string; readonly html?: string }> {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const out: Array<{ readonly text: string; readonly html?: string }> = [];
  let paraBuf: string[] = [];
  let listKind: "ul" | "ol" | null = null;
  let listItems: string[] = [];

  const flushPara = (): void => {
    if (paraBuf.length === 0) return;
    const joined = paraBuf.join("\n").trim();
    paraBuf = [];
    if (!joined) return;
    for (const chunk of joined.split(/\n{2,}/)) {
      const rich = markdownInlineToRich(chunk);
      if (!rich.text) continue;
      out.push({ text: rich.text, ...(rich.hasRich ? { html: rich.html.replace(/\n/g, "<br />") } : {}) });
    }
  };

  const flushList = (): void => {
    if (!listKind || listItems.length === 0) {
      listKind = null;
      listItems = [];
      return;
    }
    const liHtml: string[] = [];
    const liPlain: string[] = [];
    for (let idx = 0; idx < listItems.length; idx++) {
      const itemRaw = listItems[idx] ?? "";
      const rich = markdownInlineToRich(itemRaw);
      if (!rich.text) continue;
      liHtml.push(`<li>${rich.html}</li>`);
      liPlain.push(listKind === "ol" ? `${idx + 1}. ${rich.text}` : `• ${rich.text}`);
    }
    if (liHtml.length > 0) {
      out.push({
        text: liPlain.join("\n"),
        html: `<${listKind}>${liHtml.join("")}</${listKind}>`,
      });
    }
    listKind = null;
    listItems = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      if (paraBuf.length > 0) paraBuf.push("");
      continue;
    }
    const bulletMatch = /^(?:[-*•])\s+(.+)$/.exec(trimmed);
    if (bulletMatch?.[1]) {
      flushPara();
      if (listKind === "ol") flushList();
      listKind = "ul";
      listItems.push(bulletMatch[1]);
      continue;
    }
    const orderedMatch = /^(?:\d{1,2}[.)])\s+(.+)$/.exec(trimmed);
    if (orderedMatch?.[1]) {
      flushPara();
      if (listKind === "ul") flushList();
      listKind = "ol";
      listItems.push(orderedMatch[1]);
      continue;
    }
    flushList();
    paraBuf.push(trimmed);
  }
  flushList();
  flushPara();
  return out;
}

export interface EditorialCandidateMedia {
  readonly media: MediaAttachment;
  readonly slide?: number;
  readonly role: "photo" | "slide" | "figure";
  readonly label?: string;
}

interface NormalizedEditorialArticle {
  readonly title: string;
  readonly lead: string;
  readonly hookTweet?: string;
  readonly blocks: ArticleBlock[];
  readonly segments: ThreadSegment[];
}

export const EDITORIAL_ARTICLE_PROMPT_RUBRIC = [
  "Transform the raw talk material into a ready-to-publish, publication-grade X Article recap modeled on flagship conference journalism:",
  "1. Voice & Hygiene: Write in crisp, authoritative third-person prose in the manuscript's primary language. Strip all pre-talk mic checks, filler chatter ('Yeah', 'Can you hear me'), transcription glitches, and repeated slide running headers or footers.",
  "2. Hook Tweet (`hookTweet`): Craft a 1-2 sentence counterintuitive hook + speaker/event mention (`@handle` when known) + canonical archive link within 260 characters.",
  "3. Thesis Title (`title`): `[Speaker] on [Topic]: [Sharp Thesis Subtitle]` (or concise thesis-led title when no speaker is named).",
  "4. Opening Framing Blocks (before section 01):",
  "   - Cover `image` block: prefer a real stage/event `photo` CID from the candidate media list when available (otherwise the strongest opening visual slide).",
  "   - Framing `paragraph` + bullet list (`- **Date:** ...`, `- **Venue:** ...`) when event metadata is present.",
  "   - Speaker bio `paragraph` linking `@handle` when speaker facts are known.",
  "   - 3-4 sentence thesis summary `paragraph` with the central claim bolded (`**...**`), followed by `See full content: [Archive Link](...)` when an archive URL is available.",
  "   - Numbered `Contents` block (`heading` 'Contents' + bullet list `- **01** Section Title` ...).",
  "5. Synthesis Sections (`01`..`NN`, typically 6-11 thematic chapters synthesized across slides rather than 1-to-1 slide dumps):",
  "   - Each section starts with a `heading` block (`01 ...`, `02 ...`) stating a clear takeaway.",
  "   - Lead the section's opening `paragraph` with a sharp thesis sentence, then weave concrete mechanisms, examples, live audience exercises, and measurements.",
  "   - Distill structured comparisons, protocols, or takeaways into bold-keyed bullet lists (`- **Key Concept:** concrete mechanism or evidence`).",
  "   - Curate ONLY 3-4 high-information diagram/data `image` blocks across the body (referencing exact candidate `cid` or `slide` numbers); NEVER dump every slide screenshot.",
  "   - Synthesize audience Q&A into a dedicated closing section when Q&A appears in the transcript.",
  "6. Disclaimer: When the talk covers health, medicine, sleep, longevity, psychology, or finance/investment, end with a concise italic disclaimer paragraph (`*This recap is for informational purposes only and does not constitute medical or financial advice.*`).",
].join("\n");

export function normalizePolishedArticleDeliverable(input: {
  readonly rawBody: unknown;
  readonly fallbackTitle: string;
  readonly fallbackLead?: string;
  readonly candidates: readonly EditorialCandidateMedia[];
  readonly promotedBlobs?: readonly { readonly path: string; readonly cid: string; readonly mime: string; readonly alt?: string }[];
  readonly now: number;
}): NormalizedEditorialArticle | undefined {
  const obj = typeof input.rawBody === "object" && input.rawBody !== null ? (input.rawBody as Record<string, unknown>) : undefined;
  if (!obj) return undefined;
  const rawBlocks = Array.isArray(obj.blocks) ? obj.blocks : undefined;
  if (!rawBlocks || rawBlocks.length === 0) return undefined;

  const title = cleanLine(typeof obj.title === "string" ? obj.title : "") || cleanLine(input.fallbackTitle) || "Untitled";
  const lead = cleanLine(typeof obj.lead === "string" ? obj.lead : "") || cleanLine(input.fallbackLead);
  const hookTweet = cleanLine(typeof obj.hookTweet === "string" ? obj.hookTweet : typeof obj.hook === "string" ? obj.hook : "");

  const byCid = new Map<string, MediaAttachment>();
  const bySlide = new Map<number, MediaAttachment>();
  for (const cand of input.candidates) {
    if (cand.media.cid && !byCid.has(cand.media.cid)) byCid.set(cand.media.cid, cand.media);
    if (cand.slide !== undefined && cand.slide > 0 && !bySlide.has(cand.slide)) bySlide.set(cand.slide, cand.media);
  }
  const byPath = new Map<string, MediaAttachment>();
  for (const b of input.promotedBlobs ?? []) {
    if (!b.cid) continue;
    const attachment: MediaAttachment = {
      cid: b.cid,
      mime: b.mime || "image/png",
      ...(b.alt ? { alt: b.alt } : {}),
      origin: "local",
    };
    byCid.set(b.cid, attachment);
    byPath.set(b.path, attachment);
    byPath.set(`/workspace/${b.path}`, attachment);
  }

  const blocks: ArticleBlock[] = [];
  const usedImageCids = new Set<string>();
  let seq = 1;
  const nextId = (prefix: string): string => newKey(input.now + seq++, prefix);

  for (const entry of rawBlocks) {
    if (!entry || typeof entry !== "object") continue;
    const b = entry as Record<string, unknown>;
    const rawKind = typeof b.kind === "string" ? b.kind.trim().toLowerCase() : "paragraph";

    if (rawKind === "divider" || rawKind === "hr") {
      blocks.push({ id: nextId("bd"), kind: "divider" });
      continue;
    }

    if (rawKind === "image" || rawKind === "figure") {
      const cidKey = typeof b.cid === "string" ? b.cid.trim() : "";
      const pathKey = typeof b.mediaPath === "string" ? b.mediaPath.trim() : "";
      const slideNum = typeof b.slide === "number" ? Math.trunc(b.slide) : undefined;
      const resolvedMedia =
        (cidKey ? byCid.get(cidKey) : undefined) ??
        (pathKey ? byPath.get(pathKey) : undefined) ??
        (slideNum !== undefined ? bySlide.get(slideNum) : undefined);
      if (!resolvedMedia || usedImageCids.has(resolvedMedia.cid)) continue;
      usedImageCids.add(resolvedMedia.cid);
      const caption = cleanLine(typeof b.caption === "string" ? b.caption : "");
      blocks.push({
        id: nextId("bi"),
        kind: "image",
        media: resolvedMedia,
        caption,
        ...(b.width === "wide" ? { width: "wide" } : {}),
        ...(slideNum !== undefined ? { slide: slideNum } : {}),
      });
      continue;
    }

    if (rawKind === "heading" || rawKind === "h2" || rawKind === "h3") {
      const rawHeading = cleanLine(typeof b.text === "string" ? b.text : "").replace(/^#{1,4}\s+/, "");
      if (!rawHeading && typeof b.html !== "string") continue;
      const rich = typeof b.html === "string" && b.html.trim() ? markdownInlineToRich(b.html) : markdownInlineToRich(rawHeading);
      if (!rich.text) continue;
      blocks.push({
        id: nextId("bh"),
        kind: "heading",
        level: b.level === 3 || rawKind === "h3" ? 3 : 2,
        text: rich.text,
        ...(rich.hasRich ? { html: rich.html } : {}),
      });
      continue;
    }

    if (rawKind === "quote" || rawKind === "blockquote") {
      const rawQuote = cleanLine(typeof b.text === "string" ? b.text : "");
      const rich = typeof b.html === "string" && b.html.trim() ? markdownInlineToRich(b.html) : markdownInlineToRich(rawQuote);
      if (!rich.text) continue;
      const cite = cleanLine(typeof b.cite === "string" ? b.cite : "");
      blocks.push({
        id: nextId("bq"),
        kind: "quote",
        text: rich.text,
        ...(rich.hasRich ? { html: rich.html } : {}),
        ...(cite ? { cite } : {}),
      });
      continue;
    }

    if ((rawKind === "list" || rawKind === "bullet_list" || rawKind === "ordered_list") && Array.isArray(b.items)) {
      const ordered = b.ordered === true || rawKind === "ordered_list";
      const tag = ordered ? "ol" : "ul";
      const liHtml: string[] = [];
      const liPlain: string[] = [];
      for (let i = 0; i < b.items.length; i++) {
        const itemStr = typeof b.items[i] === "string" ? String(b.items[i]) : "";
        const rich = markdownInlineToRich(itemStr);
        if (!rich.text) continue;
        liHtml.push(`<li>${rich.html}</li>`);
        liPlain.push(ordered ? `${i + 1}. ${rich.text}` : `• ${rich.text}`);
      }
      if (liHtml.length > 0) {
        blocks.push({
          id: nextId("bp"),
          kind: "paragraph",
          text: liPlain.join("\n"),
          html: `<${tag}>${liHtml.join("")}</${tag}>`,
        });
      }
      continue;
    }

    const rawHtml = typeof b.html === "string" ? b.html.trim() : "";
    const rawText = typeof b.text === "string" ? b.text.trim() : "";
    if (rawHtml && /^<(?:ul|ol)\b/i.test(rawHtml)) {
      const cleanHtml = sanitizeEditorialHtml(rawHtml);
      blocks.push({
        id: nextId("bp"),
        kind: "paragraph",
        text: rawText || stripHtmlToPlain(cleanHtml),
        html: cleanHtml,
      });
      continue;
    }
    if (rawHtml) {
      const rich = markdownInlineToRich(rawHtml);
      if (rich.text) {
        blocks.push({
          id: nextId("bp"),
          kind: "paragraph",
          text: rawText ? markdownInlineToRich(rawText).text : rich.text,
          ...(rich.hasRich ? { html: rich.html } : {}),
        });
      }
      continue;
    }
    if (rawText) {
      for (const piece of splitMarkdownParagraphAndLists(rawText)) {
        blocks.push({
          id: nextId("bp"),
          kind: "paragraph",
          text: piece.text,
          ...(piece.html ? { html: piece.html } : {}),
        });
      }
    }
  }

  if (blocks.length === 0) return undefined;

  if (usedImageCids.size === 0 && input.candidates.length > 0) {
    const preferredCover = input.candidates.find((c) => c.role === "photo") ?? input.candidates[0];
    if (preferredCover) {
      blocks.unshift({
        id: nextId("bi"),
        kind: "image",
        media: preferredCover.media,
        caption: "",
        width: "wide",
        ...(preferredCover.slide !== undefined ? { slide: preferredCover.slide } : {}),
      });
    }
  }

  const baseSegments = articleToThreadSegments({ title, lead, blocks, segments: [] }, input.now + 200);
  const coverImage = blocks.find((b) => b.kind === "image" && b.media)?.media;
  const segments: ThreadSegment[] =
    hookTweet.length > 0
      ? [
          {
            id: newKey(input.now + 199, "ahook"),
            text: hookTweet,
            media: coverImage ? [coverImage] : [],
          },
          ...baseSegments.slice(0, 24),
        ]
      : baseSegments;

  return {
    title,
    lead,
    ...(hookTweet ? { hookTweet } : {}),
    blocks: blocks.slice(0, ARTICLE_BLOCK_LIMIT),
    segments,
  };
}
