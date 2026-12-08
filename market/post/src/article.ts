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
  for (const b of blocks) {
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

  for (const b of converted.blocks) {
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
          ...(cleanCap && itemMedia === allMedia.at(-1) ? { caption: cleanCap.slice(0, 1000) } : {}),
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
