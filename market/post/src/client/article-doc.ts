import { newKey } from "@pol/app-kit";
import type { JSONContent } from "@tiptap/react";
import { createElement, Fragment, type ReactNode } from "react";
import { ARTICLE_BLOCK_LIMIT, type ArticleBlock, type ArticleFigureWidth, articleParts, type MediaAttachment } from "../model.ts";

function escHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unescHtml(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function safeHref(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^(?:https?:\/\/|mailto:|\/)/i.test(trimmed)) return trimmed;
  return undefined;
}

function sanitizeInlineHtml(raw: string): string {
  return raw
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\/?(?!(?:strong|b|em|i|code|a|br|ul|ol|li|p)\b)[a-z0-9-]+[^>]*>/gi, "");
}

type InlineMark =
  | { readonly type: "bold" }
  | { readonly type: "italic" }
  | { readonly type: "code" }
  | { readonly type: "link"; readonly attrs: { readonly href: string } };

function plainTextToInlineNodes(text: string): JSONContent[] {
  if (!text) return [];
  const parts = text.split("\n");
  const out: JSONContent[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) out.push({ type: "hardBreak" });
    const piece = parts[i] ?? "";
    if (piece.length > 0) out.push({ type: "text", text: piece });
  }
  return out;
}

function inlineHtmlToNodes(html: string): JSONContent[] {
  const clean = sanitizeInlineHtml(html);
  const tokenRe = /<(\/?)(strong|b|em|i|code|a|br)\b([^>]*)>|([^<]+)/gi;
  const out: JSONContent[] = [];
  const stack: InlineMark[] = [];
  let match: RegExpExecArray | null = tokenRe.exec(clean);

  while (match) {
    const closing = match[1] === "/";
    const tag = (match[2] ?? "").toLowerCase();
    const attrs = match[3] ?? "";
    const textChunk = match[4];

    if (textChunk !== undefined) {
      const decoded = unescHtml(textChunk);
      if (decoded.length > 0) {
        out.push({
          type: "text",
          text: decoded,
          ...(stack.length > 0 ? { marks: [...stack] } : {}),
        });
      }
    } else if (tag === "br") {
      out.push({ type: "hardBreak" });
    } else if (!closing) {
      if (tag === "strong" || tag === "b") {
        stack.push({ type: "bold" });
      } else if (tag === "em" || tag === "i") {
        stack.push({ type: "italic" });
      } else if (tag === "code") {
        stack.push({ type: "code" });
      } else if (tag === "a") {
        const hrefMatch = /href=["']([^"']+)["']/i.exec(attrs);
        const href = hrefMatch?.[1] ? safeHref(unescHtml(hrefMatch[1])) : undefined;
        if (href) stack.push({ type: "link", attrs: { href } });
      }
    } else {
      const targetType =
        tag === "strong" || tag === "b"
          ? "bold"
          : tag === "em" || tag === "i"
            ? "italic"
            : tag === "code"
              ? "code"
              : tag === "a"
                ? "link"
                : "";
      for (let idx = stack.length - 1; idx >= 0; idx--) {
        if (stack[idx]?.type === targetType) {
          stack.splice(idx, 1);
          break;
        }
      }
    }
    match = tokenRe.exec(clean);
  }
  return out;
}

export type InlineTextMark = readonly [number, number] | readonly [number, number, "italic"];

export function inlineMarks(block: ArticleBlock): InlineTextMark[] | undefined {
  if ((block.kind !== "paragraph" && block.kind !== "quote") || !block.text || !block.html || !/<(?:strong|b|em|i)\b/i.test(block.html)) {
    return;
  }
  const boldSpans: [number, number][] = [];
  const italicSpans: [number, number][] = [];
  let text = "";
  const pushSpan = (list: [number, number][], start: number, end: number) => {
    if (end <= start) return;
    const prev = list.at(-1);
    if (prev && prev[1] === start) {
      prev[1] = end;
    } else {
      list.push([start, end]);
    }
  };
  const append = (nodes: readonly JSONContent[]) => {
    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      if (!node) continue;
      const start = text.length;
      if (node.type === "hardBreak") {
        text += "\n";
        const prev = nodes[idx - 1];
        const next = nodes[idx + 1];
        if (prev?.marks?.some((m) => m.type === "bold") && next?.marks?.some((m) => m.type === "bold")) {
          pushSpan(boldSpans, start, text.length);
        }
        if (prev?.marks?.some((m) => m.type === "italic") && next?.marks?.some((m) => m.type === "italic")) {
          pushSpan(italicSpans, start, text.length);
        }
        continue;
      }
      text += node.text ?? "";
      if (node.marks?.some((mark) => mark.type === "bold")) pushSpan(boldSpans, start, text.length);
      if (node.marks?.some((mark) => mark.type === "italic")) pushSpan(italicSpans, start, text.length);
    }
  };
  const list = parseListBlockHtml(block.html);
  if (list?.content) {
    for (const [i, item] of list.content.entries()) {
      if (i) text += "\n";
      text += list.type === "orderedList" ? `${i + 1}. ` : "• ";
      append(item.content?.[0]?.content ?? []);
    }
  } else {
    append(inlineHtmlToNodes(block.html));
  }
  if (text !== block.text) return;
  const out: InlineTextMark[] = [
    ...italicSpans.map(([s, e]): InlineTextMark => [s, e, "italic"]),
    ...boldSpans.map(([s, e]): InlineTextMark => [s, e]),
  ].sort((a, b) => a[0] - b[0] || b[1] - b[0] - (a[1] - a[0]));
  return out.length > 0 ? out : undefined;
}

function parseListBlockHtml(html: string): JSONContent | undefined {
  const clean = sanitizeInlineHtml(html).trim();
  const isOrdered = /^<ol\b/i.test(clean);
  const isBullet = /^<ul\b/i.test(clean);
  if (!isOrdered && !isBullet) return undefined;
  const itemRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  const items: JSONContent[] = [];
  let m: RegExpExecArray | null = itemRe.exec(clean);
  while (m) {
    const inner = (m[1] ?? "").replace(/^<p>|<\/p>$/gi, "").trim();
    const content = inlineHtmlToNodes(inner);
    items.push({
      type: "listItem",
      content: [{ type: "paragraph", ...(content.length > 0 ? { content } : {}) }],
    });
    m = itemRe.exec(clean);
  }
  if (items.length === 0) return undefined;
  return {
    type: isOrdered ? "orderedList" : "bulletList",
    content: items,
  };
}

export function serializeFigureMedia(media: MediaAttachment): string {
  return JSON.stringify(media);
}

export function parseFigureMedia(raw: unknown): MediaAttachment | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<MediaAttachment>;
    if (typeof parsed.cid === "string" && parsed.cid && typeof parsed.mime === "string" && parsed.mime) {
      return parsed as MediaAttachment;
    }
  } catch {}
  return undefined;
}

export function serializeFigureGallery(gallery: readonly MediaAttachment[] | undefined): string {
  if (!gallery || gallery.length === 0) return "";
  return JSON.stringify(gallery);
}

export function parseFigureGallery(raw: unknown): MediaAttachment[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is MediaAttachment =>
        Boolean(x && typeof x === "object" && typeof x.cid === "string" && x.cid && typeof x.mime === "string"),
      );
    }
  } catch {}
  return [];
}

function recordingAnchor(b: ArticleBlock) {
  return { ...(b.timeLabel ? { timeLabel: b.timeLabel } : {}), ...(b.slide ? { slide: b.slide } : {}) };
}

function readRecordingAnchor(node: JSONContent) {
  const time = node.attrs?.timeLabel;
  const slide = node.attrs?.slide;
  return {
    ...(typeof time === "string" && time ? { timeLabel: time } : {}),
    ...(Number.isSafeInteger(slide) && slide > 0 ? { slide: Number(slide) } : {}),
  };
}

export function blocksToTiptapDoc(blocks: readonly ArticleBlock[] | undefined): JSONContent {
  if (!blocks || blocks.length === 0) {
    return {
      type: "doc",
      content: [{ type: "paragraph" }],
    };
  }

  const content: JSONContent[] = [];

  const { body } = articleParts(blocks);
  let extraParagraphs = ARTICLE_BLOCK_LIMIT - blocks.length;
  for (const b of body) {
    if (b.kind === "divider") {
      content.push({
        type: "horizontalRule",
      });
      continue;
    }

    if (b.kind === "image" && b.media) {
      content.push({
        type: "articleFigure",
        attrs: {
          blockId: b.id,
          mediaJson: serializeFigureMedia(b.media),
          galleryJson: serializeFigureGallery(b.gallery),
          caption: b.caption ?? "",
          width: b.width === "wide" ? "wide" : "column",
          slide: b.slide ?? null,
          timeLabel: b.timeLabel ?? "",
        },
      });
      continue;
    }

    if (b.kind === "heading") {
      const inline = b.html ? inlineHtmlToNodes(b.html) : plainTextToInlineNodes(b.text ?? "");
      content.push({
        type: "heading",
        attrs: { level: b.level === 3 ? 3 : 2, ...recordingAnchor(b) },
        ...(inline.length > 0 ? { content: inline } : {}),
      });
      continue;
    }

    if (b.kind === "quote") {
      const cleanQuote = (b.text ?? "").replace(/^[「“"]+|[」”"]+$/g, "");
      const inline = b.html ? inlineHtmlToNodes(b.html) : plainTextToInlineNodes(cleanQuote);
      content.push({
        type: "blockquote",
        attrs: { cite: b.cite ?? "", ...recordingAnchor(b) },
        content: [
          {
            type: "paragraph",
            ...(inline.length > 0 ? { content: inline } : {}),
          },
        ],
      });
      continue;
    }

    if (b.html) {
      const listNode = parseListBlockHtml(b.html);
      if (listNode) {
        content.push(listNode);
        continue;
      }
      const inline = inlineHtmlToNodes(b.html);
      content.push({
        type: "paragraph",
        attrs: recordingAnchor(b),
        ...(inline.length > 0 ? { content: inline } : {}),
      });
      continue;
    }

    const text = b.text ?? "";
    const parts = text.split(/\n{2,}/);
    const subParas = b.timeLabel || parts.length - 1 > extraParagraphs ? [text] : parts;
    extraParagraphs -= subParas.length - 1;
    for (const sp of subParas) {
      const inline = plainTextToInlineNodes(sp);
      content.push({
        type: "paragraph",
        attrs: recordingAnchor(b),
        ...(inline.length > 0 ? { content: inline } : {}),
      });
    }
  }

  if (content.length === 0 || content.at(-1)?.type === "articleFigure" || content.at(-1)?.type === "horizontalRule") {
    content.push({ type: "paragraph" });
  }

  return {
    type: "doc",
    content,
  };
}

function serializeInlineNodes(nodes: readonly JSONContent[] | undefined): {
  readonly text: string;
  readonly html: string;
  readonly hasRich: boolean;
} {
  if (!nodes || nodes.length === 0) return { text: "", html: "", hasRich: false };
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  let hasRich = false;
  const nonEmptyTextNodes = nodes.filter((n) => n.type === "text" && typeof n.text === "string" && n.text.length > 0);
  const wrapWholeItalic = nonEmptyTextNodes.length > 0 && nonEmptyTextNodes.every((n) => n.marks?.some((mk) => mk.type === "italic"));
  if (wrapWholeItalic) hasRich = true;

  for (const n of nodes) {
    if (n.type === "hardBreak") {
      textParts.push("\n");
      htmlParts.push("<br />");
      continue;
    }
    if (n.type === "text" && typeof n.text === "string") {
      textParts.push(n.text);
      let chunk = escHtml(n.text);
      for (const mk of n.marks ?? []) {
        if (mk.type === "bold") {
          chunk = `<strong>${chunk}</strong>`;
          hasRich = true;
        } else if (mk.type === "italic" && !wrapWholeItalic) {
          chunk = `<em>${chunk}</em>`;
          hasRich = true;
        } else if (mk.type === "code") {
          chunk = `<code>${chunk}</code>`;
          hasRich = true;
        } else if (mk.type === "link") {
          const href = typeof mk.attrs?.href === "string" ? safeHref(mk.attrs.href) : undefined;
          if (href) {
            chunk = `<a href="${escHtml(href)}">${chunk}</a>`;
            hasRich = true;
          }
        }
      }
      htmlParts.push(chunk);
    }
  }

  const joinedHtml = htmlParts.join("");
  return {
    text: textParts.join(""),
    html: wrapWholeItalic ? `<em>${joinedHtml}</em>` : joinedHtml,
    hasRich,
  };
}

export function tiptapDocToBlocks(doc: JSONContent, now: number, prevBlocks?: readonly ArticleBlock[]): ArticleBlock[] {
  const topNodes = doc.content ?? [];
  const { cover, body } = articleParts(prevBlocks);
  const out: ArticleBlock[] = cover ? [cover] : [];
  const prevById = new Map(body.map((b) => [b.id, b]));
  const used = new Set(out.map((b) => b.id));
  let seq = 1;
  const nextId = (prefix: string, idx: number, figureId?: string): string => {
    const candidate = body[idx];
    let id = figureId || (candidate?.kind === "image" ? undefined : candidate?.id);
    while (!id || used.has(id)) id = newKey(now + seq++, prefix);
    used.add(id);
    return id;
  };

  for (let i = 0; i < topNodes.length; i++) {
    const node = topNodes[i];
    if (!node) continue;

    if (node.type === "horizontalRule") {
      out.push({
        id: nextId("bd", i),
        kind: "divider",
      });
      continue;
    }

    if (node.type === "articleFigure") {
      const attrs = node.attrs ?? {};
      const media = parseFigureMedia(attrs.mediaJson);
      if (!media) continue;
      const gallery = parseFigureGallery(attrs.galleryJson);
      const rawId = nextId("bi", i, typeof attrs.blockId === "string" ? attrs.blockId.trim() : undefined);
      const prev = prevById.get(rawId);
      const width: ArticleFigureWidth = attrs.width === "wide" ? "wide" : "column";
      const caption = typeof attrs.caption === "string" ? attrs.caption : "";
      const slide = typeof attrs.slide === "number" && Number.isFinite(attrs.slide) ? attrs.slide : prev?.slide;
      const timeLabel = typeof attrs.timeLabel === "string" && attrs.timeLabel ? attrs.timeLabel : prev?.timeLabel;
      out.push({
        id: rawId,
        kind: "image",
        media,
        ...(prev?.cover === false ? { cover: false } : {}),
        ...(gallery.length > 0 ? { gallery } : {}),
        width,
        ...(caption ? { caption } : {}),
        ...(slide !== undefined ? { slide } : {}),
        ...(timeLabel ? { timeLabel } : {}),
      });
      continue;
    }

    if (node.type === "heading") {
      const level: 2 | 3 = node.attrs?.level === 3 ? 3 : 2;
      const ser = serializeInlineNodes(node.content);
      if (!ser.text.trim() && topNodes.length > 1) continue;
      out.push({
        id: nextId("bh", i),
        ...readRecordingAnchor(node),
        kind: "heading",
        level,
        text: ser.text,
        ...(ser.hasRich ? { html: ser.html } : {}),
      });
      continue;
    }

    if (node.type === "blockquote") {
      const paraTexts: string[] = [];
      const paraHtmls: string[] = [];
      let anyRich = false;
      for (const child of node.content ?? []) {
        const ser = serializeInlineNodes(child.content);
        if (ser.text.trim()) {
          paraTexts.push(ser.text);
          paraHtmls.push(ser.html);
          if (ser.hasRich) anyRich = true;
        }
      }
      const joinedText = paraTexts.join("\n\n");
      const cite = typeof node.attrs?.cite === "string" ? node.attrs.cite.trim() : "";
      if (!joinedText.trim() && !cite && topNodes.length > 1) continue;
      out.push({
        id: nextId("bq", i),
        ...readRecordingAnchor(node),
        kind: "quote",
        text: joinedText,
        ...(anyRich ? { html: paraHtmls.join("<br /><br />") } : {}),
        ...(cite ? { cite } : {}),
      });
      continue;
    }

    if (node.type === "bulletList" || node.type === "orderedList") {
      const isOrdered = node.type === "orderedList";
      const lines: string[] = [];
      const liHtml: string[] = [];
      const items = node.content ?? [];
      for (let liIdx = 0; liIdx < items.length; liIdx++) {
        const item = items[liIdx];
        const itemTexts: string[] = [];
        const itemHtmls: string[] = [];
        for (const p of item?.content ?? []) {
          const ser = serializeInlineNodes(p.content);
          if (ser.text.trim()) {
            itemTexts.push(ser.text);
            itemHtmls.push(ser.html);
          }
        }
        if (itemTexts.length > 0) {
          lines.push(`${isOrdered ? `${liIdx + 1}.` : "•"} ${itemTexts.join(" ")}`);
          liHtml.push(`<li>${itemHtmls.join("<br />")}</li>`);
        }
      }
      if (lines.length === 0) continue;
      const tag = isOrdered ? "ol" : "ul";
      out.push({
        id: nextId("bl", i),
        kind: "paragraph",
        text: lines.join("\n"),
        html: `<${tag}>${liHtml.join("")}</${tag}>`,
      });
      continue;
    }

    if (node.type === "paragraph") {
      const ser = serializeInlineNodes(node.content);
      const isTrailingAfterFigure =
        !ser.text.trim() &&
        i === topNodes.length - 1 &&
        i > 0 &&
        (topNodes[i - 1]?.type === "articleFigure" || topNodes[i - 1]?.type === "horizontalRule");
      if (isTrailingAfterFigure) continue;
      out.push({
        id: nextId("bp", i),
        ...readRecordingAnchor(node),
        kind: "paragraph",
        text: ser.text,
        ...(ser.hasRich ? { html: ser.html } : {}),
      });
    }
  }

  if (out.length === 0) {
    out.push({
      id: newKey(now, "bp0"),
      kind: "paragraph",
      text: "",
    });
  }

  return out;
}

export function renderInlineRichReact(html: string, keyPrefix: string): ReactNode {
  const nodes = inlineHtmlToNodes(html);
  const seen = new Map<string, number>();
  return nodes.map((n) => {
    const sig = n.type === "hardBreak" ? "br" : `${n.text ?? ""}:${(n.marks ?? []).map((m) => m.type).join(",")}`;
    const count = (seen.get(sig) ?? 0) + 1;
    seen.set(sig, count);
    const k = `${keyPrefix}-${sig.slice(0, 12)}-${count}`;
    if (n.type === "hardBreak") return createElement("br", { key: k });
    let el: ReactNode = n.text ?? "";
    for (const mk of n.marks ?? []) {
      if (mk.type === "bold") el = createElement("strong", { key: `${k}-b` }, el);
      else if (mk.type === "italic") el = createElement("em", { key: `${k}-i` }, el);
      else if (mk.type === "code") el = createElement("code", { key: `${k}-c` }, el);
      else if (mk.type === "link" && typeof mk.attrs?.href === "string") {
        el = createElement("a", { key: `${k}-a`, href: mk.attrs.href, target: "_blank", rel: "noopener noreferrer" }, el);
      }
    }
    return createElement(Fragment, { key: k }, el);
  });
}

export function renderRichParagraphOrListReact(block: ArticleBlock): ReactNode {
  if (block.html) {
    const listNode = parseListBlockHtml(block.html);
    if (listNode) {
      const tag = listNode.type === "orderedList" ? "ol" : "ul";
      const seenItems = new Map<string, number>();
      return createElement(
        tag,
        { key: block.id },
        (listNode.content ?? []).map((li) => {
          const innerPara = li.content?.[0];
          const ser = serializeInlineNodes(innerPara?.content);
          const itemSig = ser.text.slice(0, 18) || "item";
          const count = (seenItems.get(itemSig) ?? 0) + 1;
          seenItems.set(itemSig, count);
          const itemKey = `${block.id}-li-${itemSig}-${count}`;
          return createElement("li", { key: itemKey }, ser.hasRich ? renderInlineRichReact(ser.html, itemKey) : ser.text);
        }),
      );
    }
    return createElement("p", { key: block.id }, renderInlineRichReact(block.html, block.id));
  }
  if (!block.text) return null;
  const paras = block.text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const seenParas = new Map<string, number>();
  return paras.map((p) => {
    const sig = p.slice(0, 20);
    const count = (seenParas.get(sig) ?? 0) + 1;
    seenParas.set(sig, count);
    return createElement("p", { key: `${block.id}-${sig}-${count}` }, p);
  });
}

export function measureArticleReading(
  title: string | undefined,
  lead: string | undefined,
  blocks: readonly ArticleBlock[] | undefined,
): { readonly units: number; readonly isCjk: boolean; readonly minutes: number } {
  const combined = [title ?? "", lead ?? "", ...(blocks ?? []).map((b) => b.text ?? "")].join(" ").trim();
  if (!combined) return { units: 0, isCjk: false, minutes: 1 };
  const cjkChars = (combined.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const latinWords = combined
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  const isCjk = cjkChars >= latinWords;
  const units = cjkChars + latinWords;
  const minutes = Math.max(1, Math.round(cjkChars / 420 + latinWords / 210 || 1));
  return { units, isCjk, minutes };
}
