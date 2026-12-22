import {
  cleanManuscript,
  type Manuscript,
  type ManuscriptKind,
  type ManuscriptLink,
  type ManuscriptPara,
  type ManuscriptSection,
  manuscriptProblems,
  manuscriptSubtitle,
  normalizeManuscriptInline,
  RECAP_SUBTITLE_MAX,
} from "@pol/app-kit";
import { isSafeInternalRoute } from "@pol/contract/routes";
import { ELEMENT_NODE, type ElementNode, type Node as HtmlNode, parse, TEXT_NODE } from "ultrahtml";

const TITLE_MAX = 200;
const HEADING_MAX = 200;
const PARA_MAX = 4000;

function hasUnsafeHrefChar(value: string): boolean {
  if (/\s/u.test(value)) return true;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

export interface ResolvedEditorImage {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly bytes?: Uint8Array;
  readonly w?: number;
  readonly h?: number;
  readonly photo?: string;
  readonly title?: string;
}

interface HtmlToManuscriptInput {
  readonly title: string;
  readonly subtitle?: string;
  readonly summary?: string;
  readonly html: string;
  readonly resolveImage?: (src: string) => ResolvedEditorImage | undefined;
}

interface ManuscriptFigureInput {
  readonly photo: string;
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly bytes?: Uint8Array;
  readonly w?: number;
  readonly h?: number;
  readonly title?: string;
}

type HtmlToManuscriptResult =
  | {
      readonly ok: true;
      readonly manuscript: Manuscript;
      readonly figures: readonly ManuscriptFigureInput[];
    }
  | {
      readonly ok: false;
      readonly problems: readonly string[];
    };

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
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

function decodeHtmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (full, dec?: string, hex?: string, named?: string) => {
    if (dec !== undefined) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (hex !== undefined) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (named !== undefined) {
      return NAMED_ENTITIES[named] ?? full;
    }
    return full;
  });
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replaceAll('"', "&quot;");
}

function cleanHref(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = decodeHtmlEntities(raw).trim();
  if (!trimmed || trimmed.length > 2048 || hasUnsafeHrefChar(trimmed)) return undefined;
  if (isSafeInternalRoute(trimmed)) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname || parsed.username || parsed.password) {
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}

function isWhitespaceNode(node: HtmlNode): boolean {
  return node.type === TEXT_NODE && decodeHtmlEntities(String((node as { value?: string }).value ?? "")).trim() === "";
}

function tagOf(node: HtmlNode): string {
  return node.type === ELEMENT_NODE ? ((node as ElementNode).name ?? "").toLowerCase() : "";
}

interface ExtractedInline {
  readonly text: string;
  readonly marks?: readonly (readonly [number, number])[];
  readonly links?: readonly ManuscriptLink[];
}

function extractInline(
  nodes: readonly HtmlNode[],
  problems: string[],
  options: { readonly allowFormatting: boolean; readonly context: string },
): ExtractedInline {
  let rawText = "";
  const rawMarks: [number, number][] = [];
  const rawLinks: { start: number; end: number; href: string }[] = [];

  const walk = (list: readonly HtmlNode[], boldDepth: number, linkDepth: number): void => {
    for (const node of list) {
      if (node.type === TEXT_NODE) {
        rawText += decodeHtmlEntities(String((node as { value?: string }).value ?? ""));
        continue;
      }
      if (node.type !== ELEMENT_NODE) continue;
      const el = node as ElementNode;
      const tag = (el.name ?? "").toLowerCase();
      const children = el.children ?? [];

      if (tag === "br") {
        rawText += " ";
        continue;
      }
      if (tag === "code" || tag === "kbd" || tag === "samp" || tag === "var") {
        problems.push("Inline code is not supported in published articles. Use plain text or bold emphasis.");
        return;
      }
      if (tag === "em" || tag === "i") {
        problems.push(
          "Partial inline italic text is not supported. Use bold for inline emphasis, or make the entire paragraph italic for a note.",
        );
        return;
      }
      if (tag === "s" || tag === "del" || tag === "strike") {
        problems.push("Strikethrough text is not supported in published articles.");
        return;
      }
      if (tag === "u" || tag === "sub" || tag === "sup" || tag === "mark") {
        problems.push(`Unsupported inline formatting (<${tag}>) cannot be published without loss.`);
        return;
      }
      if (tag === "img") {
        problems.push("Place images on their own line rather than inside a text paragraph.");
        return;
      }
      if (tag === "strong" || tag === "b") {
        if (!options.allowFormatting) {
          problems.push(`${options.context} cannot contain bold formatting.`);
          return;
        }
        const start = rawText.length;
        walk(children, boldDepth + 1, linkDepth);
        const end = rawText.length;
        if (boldDepth === 0 && end > start) rawMarks.push([start, end]);
        continue;
      }
      if (tag === "a") {
        if (!options.allowFormatting) {
          problems.push(`${options.context} cannot contain links.`);
          return;
        }
        if (linkDepth > 0) {
          problems.push("Nested links are not supported.");
          return;
        }
        const href = cleanHref(el.attributes?.href);
        if (!href) {
          problems.push("Every link must use a valid http://, https://, or internal / path.");
          return;
        }
        const start = rawText.length;
        walk(children, boldDepth, linkDepth + 1);
        const end = rawText.length;
        if (end > start) rawLinks.push({ start, end, href });
        continue;
      }
      if (tag === "span") {
        walk(children, boldDepth, linkDepth);
        continue;
      }
      problems.push(`Unsupported element (<${tag}>) inside ${options.context.toLowerCase()}.`);
      return;
    }
  };

  walk(nodes, 0, 0);
  return normalizeManuscriptInline(rawText, rawMarks, rawLinks);
}

function unwrapTopBlocks(nodes: readonly HtmlNode[]): readonly HtmlNode[] {
  const meaningful = nodes.filter((n) => !isWhitespaceNode(n));
  if (meaningful.length === 1 && meaningful[0]?.type === ELEMENT_NODE) {
    const tag = tagOf(meaningful[0]);
    if (tag === "html" || tag === "body" || tag === "article" || tag === "main" || tag === "div") {
      return unwrapTopBlocks((meaningful[0] as ElementNode).children ?? []);
    }
  }
  const htmlEl = meaningful.find((n) => tagOf(n) === "html") as ElementNode | undefined;
  if (htmlEl) {
    const bodyEl = (htmlEl.children ?? []).find((n) => tagOf(n) === "body") as ElementNode | undefined;
    return unwrapTopBlocks(bodyEl ? (bodyEl.children ?? []) : (htmlEl.children ?? []));
  }
  return nodes;
}

function singleChildElement(el: ElementNode, allowedTags: ReadonlySet<string>): ElementNode | undefined {
  const nonWs = (el.children ?? []).filter((c) => !isWhitespaceNode(c));
  if (nonWs.length !== 1 || nonWs[0]?.type !== ELEMENT_NODE) return undefined;
  const child = nonWs[0] as ElementNode;
  return allowedTags.has((child.name ?? "").toLowerCase()) ? child : undefined;
}

export function htmlToManuscript(input: HtmlToManuscriptInput): HtmlToManuscriptResult {
  const problems: string[] = [];
  const title = input.title.trim().replace(/\s+/gu, " ");
  if (!title) {
    problems.push("Enter an article title before publishing.");
  } else if (title.length > TITLE_MAX) {
    problems.push(`Shorten the article title to ${TITLE_MAX} characters or fewer.`);
  }

  const rawSubtitle = input.subtitle?.trim().replace(/\s+/gu, " ") ?? "";
  if (rawSubtitle.length > RECAP_SUBTITLE_MAX) {
    problems.push(`Shorten the subtitle to ${RECAP_SUBTITLE_MAX} characters or fewer.`);
  }

  const lead = input.summary?.trim().replace(/\s+/gu, " ") ?? "";
  if (lead.length > PARA_MAX) {
    problems.push(`Shorten the summary to ${PARA_MAX} characters or fewer.`);
  }

  const subtitle = rawSubtitle ? manuscriptSubtitle(rawSubtitle, title, lead || undefined) : undefined;

  let ast: HtmlNode;
  try {
    ast = parse(input.html || "");
  } catch {
    return { ok: false, problems: ["The article HTML could not be parsed."] };
  }

  const topNodes = unwrapTopBlocks((ast as { children?: HtmlNode[] }).children ?? []);
  const sections: { title?: string; paragraphs: ManuscriptPara[] }[] = [];
  const figuresByCid = new Map<string, ManuscriptFigureInput>();

  const currentSection = (): { title?: string; paragraphs: ManuscriptPara[] } => {
    const last = sections.at(-1);
    if (last) return last;
    const created: { title?: string; paragraphs: ManuscriptPara[] } = { paragraphs: [] };
    sections.push(created);
    return created;
  };

  const addFigureBlock = (imgEl: ElementNode, captionNodes: readonly HtmlNode[] | undefined): void => {
    const src = decodeHtmlEntities(imgEl.attributes?.src ?? "").trim();
    if (!src) {
      problems.push("An image in this article has no source. Re-upload the image.");
      return;
    }
    const resolved = input.resolveImage?.(src);
    if (!resolved) {
      if (/^https?:\/\//i.test(src)) {
        problems.push("External image URLs are not supported. Upload the image directly into the article.");
      } else {
        problems.push("An image in this article is missing from local media. Re-upload it before publishing.");
      }
      return;
    }
    const alt = decodeHtmlEntities(imgEl.attributes?.alt ?? "")
      .trim()
      .replace(/\s+/gu, " ");
    if (alt.length > PARA_MAX) {
      problems.push(`Shorten image alt text to ${PARA_MAX} characters or fewer.`);
      return;
    }
    const attrCaption = decodeHtmlEntities(imgEl.attributes?.["data-caption"] ?? "").trim();
    const captionInline = captionNodes
      ? extractInline(captionNodes, problems, { allowFormatting: true, context: "Figure caption" })
      : normalizeManuscriptInline(attrCaption, [], []);
    if (captionInline.text.length > PARA_MAX) {
      problems.push(`Shorten figure captions to ${PARA_MAX} characters or fewer.`);
      return;
    }
    const fallbackPhoto = `fig-${resolved.cid.replace(/[^A-Za-z0-9]/g, "").slice(-16) || "image"}`;
    const photoId = resolved.photo || fallbackPhoto;
    if (!figuresByCid.has(resolved.cid)) {
      figuresByCid.set(resolved.cid, {
        photo: photoId,
        cid: resolved.cid,
        type: resolved.mime,
        size: resolved.size,
        ...(resolved.bytes ? { bytes: resolved.bytes } : {}),
        ...(resolved.w ? { w: resolved.w } : {}),
        ...(resolved.h ? { h: resolved.h } : {}),
        ...(resolved.title || captionInline.text ? { title: (resolved.title || captionInline.text).slice(0, 200) } : {}),
      });
    }
    const storedFig = figuresByCid.get(resolved.cid);
    const canonicalPhoto = storedFig?.photo ?? photoId;
    currentSection().paragraphs.push({
      t: 0,
      kind: "figure",
      text: captionInline.text,
      ...(captionInline.marks?.length ? { marks: captionInline.marks } : {}),
      ...(captionInline.links?.length ? { links: captionInline.links } : {}),
      ...(alt ? { alt } : {}),
      photo: canonicalPhoto,
      cid: resolved.cid,
      mime: resolved.mime,
      ...(resolved.w ? { w: resolved.w } : {}),
      ...(resolved.h ? { h: resolved.h } : {}),
    });
  };

  for (const node of topNodes) {
    if (isWhitespaceNode(node)) continue;
    if (node.type === TEXT_NODE) {
      const bare = normalizeManuscriptInline(decodeHtmlEntities(String((node as { value?: string }).value ?? "")), [], []);
      if (bare.text) {
        if (bare.text.length > PARA_MAX) {
          problems.push(`Shorten paragraphs to ${PARA_MAX} characters or fewer.`);
        } else {
          currentSection().paragraphs.push({ t: 0, text: bare.text });
        }
      }
      continue;
    }
    if (node.type !== ELEMENT_NODE) continue;
    const el = node as ElementNode;
    const tag = (el.name ?? "").toLowerCase();

    if (tag === "pre") {
      problems.push("Code blocks are not supported in published articles.");
      continue;
    }
    if (tag === "hr") {
      problems.push("Horizontal dividers are not supported. Use section headings (H2) instead.");
      continue;
    }
    if (tag === "table") {
      problems.push("Tables are not supported in published articles.");
      continue;
    }
    if (tag === "h1") {
      problems.push("Use the article title field instead of H1 headings inside the body.");
      continue;
    }
    if (tag === "h4" || tag === "h5" || tag === "h6") {
      problems.push("Only H2 and H3 headings are supported in published articles.");
      continue;
    }
    if (tag === "h2") {
      const prev = sections.at(-1);
      if (prev && prev.title !== undefined && prev.paragraphs.length === 0) {
        problems.push("Each section heading (H2) must contain at least one paragraph, list, quote, or figure.");
      }
      const inline = extractInline(el.children ?? [], problems, { allowFormatting: false, context: "Section heading (H2)" });
      if (!inline.text) {
        problems.push("Section headings (H2) cannot be empty.");
        continue;
      }
      if (inline.text.length > HEADING_MAX) {
        problems.push(`Shorten section headings (H2) to ${HEADING_MAX} characters or fewer.`);
        continue;
      }
      sections.push({ title: inline.text, paragraphs: [] });
      continue;
    }
    if (tag === "h3") {
      const inline = extractInline(el.children ?? [], problems, { allowFormatting: true, context: "Subheading (H3)" });
      if (!inline.text) {
        problems.push("Subheadings (H3) cannot be empty.");
        continue;
      }
      if (inline.text.length > HEADING_MAX) {
        problems.push(`Shorten subheadings (H3) to ${HEADING_MAX} characters or fewer.`);
        continue;
      }
      currentSection().paragraphs.push({
        t: 0,
        kind: "sub",
        text: inline.text,
        ...(inline.marks?.length ? { marks: inline.marks } : {}),
        ...(inline.links?.length ? { links: inline.links } : {}),
      });
      continue;
    }
    if (tag === "p") {
      const onlyImg = singleChildElement(el, new Set(["img"]));
      if (onlyImg) {
        addFigureBlock(onlyImg, undefined);
        continue;
      }
      const onlyItalic = singleChildElement(el, new Set(["em", "i"]));
      if (onlyItalic) {
        const noteInline = extractInline(onlyItalic.children ?? [], problems, {
          allowFormatting: false,
          context: "Italic note paragraph",
        });
        if (!noteInline.text) continue;
        if (noteInline.text.length > PARA_MAX) {
          problems.push(`Shorten paragraphs to ${PARA_MAX} characters or fewer.`);
          continue;
        }
        currentSection().paragraphs.push({ t: 0, kind: "note", text: noteInline.text });
        continue;
      }
      const inline = extractInline(el.children ?? [], problems, { allowFormatting: true, context: "Paragraph" });
      if (!inline.text) continue;
      if (inline.text.length > PARA_MAX) {
        problems.push(`Shorten paragraphs to ${PARA_MAX} characters or fewer.`);
        continue;
      }
      currentSection().paragraphs.push({
        t: 0,
        text: inline.text,
        ...(inline.marks?.length ? { marks: inline.marks } : {}),
        ...(inline.links?.length ? { links: inline.links } : {}),
      });
      continue;
    }
    if (tag === "ul" || tag === "ol") {
      const listKind: ManuscriptKind = tag === "ol" ? "step" : "point";
      const items = (el.children ?? []).filter((c) => !isWhitespaceNode(c));
      if (items.length === 0) continue;
      for (const itemNode of items) {
        if (itemNode.type !== ELEMENT_NODE || tagOf(itemNode) !== "li") {
          problems.push("Lists may only contain list items (<li>).");
          continue;
        }
        const li = itemNode as ElementNode;
        const liChildren = (li.children ?? []).filter((c) => !isWhitespaceNode(c));
        const hasNestedList = liChildren.some((c) => tagOf(c) === "ul" || tagOf(c) === "ol");
        if (hasNestedList) {
          problems.push("Nested lists are not supported in published articles.");
          continue;
        }
        let inlineSource: readonly HtmlNode[] = li.children ?? [];
        if (liChildren.length === 1 && tagOf(liChildren[0]!) === "p") {
          inlineSource = (liChildren[0] as ElementNode).children ?? [];
        } else if (liChildren.some((c) => c.type === ELEMENT_NODE && !new Set(["strong", "b", "a", "br", "span"]).has(tagOf(c)))) {
          problems.push("Each list item must be a single paragraph without nested blocks.");
          continue;
        }
        const inline = extractInline(inlineSource, problems, { allowFormatting: true, context: "List item" });
        if (!inline.text) continue;
        if (inline.text.length > PARA_MAX) {
          problems.push(`Shorten list items to ${PARA_MAX} characters or fewer.`);
          continue;
        }
        currentSection().paragraphs.push({
          t: 0,
          kind: listKind,
          text: inline.text,
          ...(inline.marks?.length ? { marks: inline.marks } : {}),
          ...(inline.links?.length ? { links: inline.links } : {}),
        });
      }
      continue;
    }
    if (tag === "blockquote") {
      let cite = decodeHtmlEntities(el.attributes?.["data-cite"] ?? "")
        .trim()
        .replace(/\s+/gu, " ");
      const bqChildren = (el.children ?? []).filter((c) => !isWhitespaceNode(c));
      const bodyNodes: HtmlNode[] = [];
      for (const child of bqChildren) {
        const cTag = tagOf(child);
        if (cTag === "cite" && !cite) {
          const cInline = extractInline((child as ElementNode).children ?? [], problems, {
            allowFormatting: false,
            context: "Quote citation",
          });
          cite = cInline.text.replace(/^[—–-]\s*/, "");
          continue;
        }
        bodyNodes.push(child);
      }
      if (!cite && bodyNodes.length === 2 && tagOf(bodyNodes[1]!) === "p") {
        const secondPreviewProblems: string[] = [];
        const secondInline = extractInline((bodyNodes[1] as ElementNode).children ?? [], secondPreviewProblems, {
          allowFormatting: false,
          context: "Quote citation",
        });
        const citeMatch = /^[—–]\s*(.+)$/.exec(secondInline.text);
        if (secondPreviewProblems.length === 0 && citeMatch?.[1]) {
          cite = citeMatch[1].trim();
          bodyNodes.pop();
        }
      }
      if (cite.length > HEADING_MAX) {
        problems.push(`Shorten quote citations to ${HEADING_MAX} characters or fewer.`);
        continue;
      }
      let quoteInlineNodes: readonly HtmlNode[] = bodyNodes;
      if (bodyNodes.length === 1 && tagOf(bodyNodes[0]!) === "p") {
        quoteInlineNodes = (bodyNodes[0] as ElementNode).children ?? [];
      } else if (bodyNodes.some((c) => c.type === ELEMENT_NODE && !new Set(["strong", "b", "a", "br", "span"]).has(tagOf(c)))) {
        problems.push("Each blockquote must be a single paragraph with an optional citation.");
        continue;
      }
      const inline = extractInline(quoteInlineNodes, problems, { allowFormatting: true, context: "Blockquote" });
      if (!inline.text) {
        problems.push("Blockquotes cannot be empty.");
        continue;
      }
      if (inline.text.length > PARA_MAX) {
        problems.push(`Shorten blockquotes to ${PARA_MAX} characters or fewer.`);
        continue;
      }
      currentSection().paragraphs.push({
        t: 0,
        kind: "quote",
        text: inline.text,
        ...(inline.marks?.length ? { marks: inline.marks } : {}),
        ...(inline.links?.length ? { links: inline.links } : {}),
        ...(cite ? { cite } : {}),
      });
      continue;
    }
    if (tag === "img") {
      addFigureBlock(el, undefined);
      continue;
    }
    if (tag === "figure") {
      const figKids = (el.children ?? []).filter((c) => !isWhitespaceNode(c));
      let imgEl: ElementNode | undefined;
      let capEl: ElementNode | undefined;
      let unexpected = false;
      for (const fk of figKids) {
        const fTag = tagOf(fk);
        if (fTag === "img" && !imgEl) imgEl = fk as ElementNode;
        else if (fTag === "figcaption" && !capEl) capEl = fk as ElementNode;
        else unexpected = true;
      }
      if (unexpected || !imgEl) {
        problems.push("Each figure must contain one uploaded image and an optional caption.");
        continue;
      }
      addFigureBlock(imgEl, capEl?.children ?? []);
      continue;
    }
    problems.push(`Unsupported block element (<${tag}>) cannot be published without data loss.`);
  }

  const trailingSection = sections.at(-1);
  if (trailingSection && trailingSection.title !== undefined && trailingSection.paragraphs.length === 0) {
    problems.push("Each section heading (H2) must contain at least one paragraph, list, quote, or figure.");
  }

  if (problems.length > 0) {
    return { ok: false, problems };
  }

  const builtSections: ManuscriptSection[] = sections
    .filter((s) => s.paragraphs.length > 0)
    .map((s) => ({
      t: 0,
      slide: 0,
      ...(s.title ? { title: s.title } : {}),
      paragraphs: s.paragraphs,
    }));

  if (builtSections.length === 0) {
    return { ok: false, problems: ["Write at least one paragraph before publishing."] };
  }

  const candidate: Manuscript = {
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(lead ? { lead } : {}),
    sections: builtSections,
  };
  const cleaned = cleanManuscript(candidate, 0);
  const validationProblems = manuscriptProblems(cleaned, { pages: 0, durMs: 0, standalone: true });
  if (!cleaned || validationProblems.length > 0) {
    return { ok: false, problems: validationProblems.length > 0 ? validationProblems : ["The article structure is invalid."] };
  }

  return {
    ok: true,
    manuscript: cleaned,
    figures: [...figuresByCid.values()],
  };
}

function renderInlineHtml(p: Pick<ManuscriptPara, "text" | "marks" | "links">): string {
  const text = p.text;
  const marks = p.marks ?? [];
  const links = p.links ?? [];
  if (marks.length === 0 && links.length === 0) return escapeHtml(text);

  const boundaries = new Set<number>([0, text.length]);
  for (const [s, e] of marks) {
    if (s >= 0 && s <= text.length) boundaries.add(s);
    if (e >= 0 && e <= text.length) boundaries.add(e);
  }
  for (const l of links) {
    if (l.start >= 0 && l.start <= text.length) boundaries.add(l.start);
    if (l.end >= 0 && l.end <= text.length) boundaries.add(l.end);
  }
  const points = [...boundaries].sort((a, b) => a - b);
  let out = "";
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]!;
    const end = points[i + 1]!;
    if (end <= start) continue;
    let chunk = escapeHtml(text.slice(start, end));
    const inBold = marks.some(([ms, me]) => ms <= start && end <= me);
    const activeLink = links.find((l) => l.start <= start && end <= l.end);
    if (inBold) chunk = `<strong>${chunk}</strong>`;
    if (activeLink) chunk = `<a href="${escapeAttr(activeLink.href)}">${chunk}</a>`;
    out += chunk;
  }
  return out.replace(/<\/a><a href="([^"]+)">/g, (_full, href: string, offset: number) => {
    const before = out.slice(0, offset);
    const openIdx = before.lastIndexOf('<a href="');
    if (openIdx < 0) return `</a><a href="${href}">`;
    const start = openIdx + '<a href="'.length;
    const quoteIdx = before.indexOf('"', start);
    const prevHref = quoteIdx >= 0 ? before.slice(start, quoteIdx) : "";
    return prevHref === href ? "" : `</a><a href="${href}">`;
  });
}

function mergeAdjacentLinks(html: string): string {
  return html.replace(/<a href="([^"]+)">((?:(?!<\/a>).)*)<\/a><a href="\1">/g, '<a href="$1">$2');
}

export function manuscriptToHtml(
  manuscript: Manuscript,
  resolveImageSrc?: (para: ManuscriptPara) => string | undefined,
): { readonly title: string; readonly subtitle?: string; readonly summary: string; readonly html: string } {
  const blocks: string[] = [];
  for (const section of manuscript.sections) {
    if (section.title) {
      blocks.push(`<h2>${escapeHtml(section.title)}</h2>`);
    }
    const paras = section.paragraphs;
    for (let i = 0; i < paras.length; i++) {
      const p = paras[i];
      if (!p) continue;
      if (p.kind === "sub") {
        blocks.push(`<h3>${mergeAdjacentLinks(renderInlineHtml(p))}</h3>`);
        continue;
      }
      if (p.kind === "note") {
        blocks.push(`<p><em>${escapeHtml(p.text)}</em></p>`);
        continue;
      }
      if (p.kind === "point" || p.kind === "step") {
        const tag = p.kind === "step" ? "ol" : "ul";
        const items: string[] = [];
        let cur: ManuscriptPara | undefined = p;
        while (cur && cur.kind === p.kind) {
          items.push(`<li><p>${mergeAdjacentLinks(renderInlineHtml(cur))}</p></li>`);
          cur = paras[++i];
        }
        i--;
        blocks.push(`<${tag}>${items.join("")}</${tag}>`);
        continue;
      }
      if (p.kind === "quote") {
        const citeAttr = p.cite ? ` data-cite="${escapeAttr(p.cite)}"` : "";
        blocks.push(`<blockquote${citeAttr}><p>${mergeAdjacentLinks(renderInlineHtml(p))}</p></blockquote>`);
        continue;
      }
      if (p.kind === "figure") {
        const src = resolveImageSrc?.(p) ?? (p.cid ? `/.well-known/rasl/${p.cid}` : "");
        const capHtml = p.text ? `<figcaption>${mergeAdjacentLinks(renderInlineHtml(p))}</figcaption>` : "";
        blocks.push(`<figure><img src="${escapeAttr(src)}" alt="${escapeAttr(p.alt ?? "")}">${capHtml}</figure>`);
        continue;
      }
      blocks.push(`<p>${mergeAdjacentLinks(renderInlineHtml(p))}</p>`);
    }
  }
  return {
    title: manuscript.title ?? "",
    ...(manuscript.subtitle ? { subtitle: manuscript.subtitle } : {}),
    summary: manuscript.lead ?? "",
    html: blocks.join(""),
  };
}
