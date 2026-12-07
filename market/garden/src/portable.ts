import { refusal } from "@pol/app-kit";
import { sha256 } from "@pol/zu";
import { bytesToDataUrl, dataUrlBytes } from "./bytes.ts";
import { blocksText, cleanHref, draftFrom, LIMIT, prune } from "./draft.ts";
import type { Avatar, Block, Draft, Page, Profile, Run, SiteStyle } from "./model.ts";
import { RETIRED } from "./themes.ts";

type Obj = Record<string, unknown>;
type Skipped = "video" | "audio" | "file";

const obj = (x: unknown): Obj => (x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
const isHex64 = (s: unknown): boolean => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const isName = (s: unknown): s is string => typeof s === "string" && /^[0-9a-z]{1,16}$/.test(s) && !(s in Object.prototype);

const GARDEN_SOURCE_FORMAT = "sibian-garden";
const FORMAT_VERSION = 2;

const hexOf = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

function pageOrder(site: { readonly root: string; readonly pages: Readonly<Record<string, Page>> }): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const visit = (id: string): void => {
    if (seen.has(id) || !Object.hasOwn(site.pages, id)) return;
    seen.add(id);
    out.push(id);
    for (const b of site.pages[id]?.blocks ?? []) {
      if (b.type === "pageLink") {
        const pid = String(obj(b.props).pageId ?? "");
        if (pid) visit(pid);
      }
    }
  };
  visit(site.root);
  return out;
}

export function exportPageMarkdown(
  site: { readonly root: string; readonly pages: Readonly<Record<string, Page>>; readonly profile?: { readonly name?: string } },
  pageId: string,
  untitled = "Untitled",
): string {
  const page = Object.hasOwn(site.pages, pageId) ? site.pages[pageId] : undefined;
  if (!page) return "";
  const title = page.title || (pageId === site.root ? site.profile?.name : "") || untitled;
  const body = blocksText(page.blocks, (pid) => (Object.hasOwn(site.pages, pid) ? site.pages[pid]?.title || untitled : untitled));
  return body ? `${title}\n\n${body}` : title;
}

export function exportSiteMarkdown(
  site: { readonly root: string; readonly pages: Readonly<Record<string, Page>>; readonly profile?: { readonly name?: string } },
  untitled = "Untitled",
): string {
  return pageOrder(site)
    .map((id) => exportPageMarkdown(site, id, untitled))
    .filter((chunk) => chunk !== "")
    .join("\n\n\n");
}

export function exportSiteSourceJson(draft: Draft): string {
  const { rev: _rev, pubRev: _pubRev, based: _based, meta, ...rest } = draft;
  return JSON.stringify(
    {
      ...rest,
      format: GARDEN_SOURCE_FORMAT,
      v: FORMAT_VERSION,
      meta: meta.ghost ? { ghost: true } : {},
      files: {},
    },
    null,
    2,
  );
}

function parseInlineRuns(raw: string): Run[] {
  const runs: Run[] = [];
  const pattern = /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*)/g;
  let last = 0;
  for (const m of raw.matchAll(pattern)) {
    const at = m.index ?? 0;
    if (at > last) runs.push({ text: raw.slice(last, at) });
    const tok = m[0];
    if (tok.startsWith("[")) {
      const parsed = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      const href = cleanHref(parsed?.[2]);
      const label = parsed?.[1] ?? tok;
      runs.push(href ? { text: label, href } : { text: label });
    } else if (tok.startsWith("`")) {
      runs.push({ text: tok.slice(1, -1), code: true });
    } else if (tok.startsWith("**")) {
      runs.push({ text: tok.slice(2, -2), bold: true });
    } else if (tok.startsWith("~~")) {
      runs.push({ text: tok.slice(2, -2), strike: true });
    } else if (tok.startsWith("*")) {
      runs.push({ text: tok.slice(1, -1), italic: true });
    }
    last = at + tok.length;
  }
  if (last < raw.length) runs.push({ text: raw.slice(last) });
  return runs.filter((r) => r.text.length > 0);
}

export function markdownToBlocks(markdown: string, newId: (n?: number) => string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      if (inCode) {
        out.push({ id: newId(6), type: "codeBlock", content: codeLines.length ? [{ text: codeLines.join("\n") }] : [] });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }
    if (trimmed === "") continue;
    const indentMatch = /^(\s*)/.exec(rawLine);
    const indent = Math.min(LIMIT.indent, Math.floor((indentMatch?.[1]?.length ?? 0) / 2));
    const withIndent = (b: Block): Block => (indent > 0 ? { ...b, indent } : b);

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push({ id: newId(6), type: "divider" });
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = (heading[1] ?? "##").length;
      out.push({ id: newId(6), type: "heading", props: { level }, content: parseInlineRuns(heading[2] ?? "") });
      continue;
    }
    const check = /^[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
    if (check) {
      out.push(
        withIndent({
          id: newId(6),
          type: "checkListItem",
          props: { checked: (check[1] ?? "").toLowerCase() === "x" },
          content: parseInlineRuns(check[2] ?? ""),
        }),
      );
      continue;
    }
    const bullet = /^[-*+•]\s+(.+)$/.exec(trimmed);
    if (bullet) {
      out.push(withIndent({ id: newId(6), type: "bulletListItem", content: parseInlineRuns(bullet[1] ?? "") }));
      continue;
    }
    const numbered = /^\d{1,3}[.)]\s+(.+)$/.exec(trimmed);
    if (numbered) {
      out.push(withIndent({ id: newId(6), type: "numberedListItem", content: parseInlineRuns(numbered[1] ?? "") }));
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      out.push(withIndent({ id: newId(6), type: "quote", content: parseInlineRuns(quote[1] ?? "") }));
      continue;
    }
    out.push(withIndent({ id: newId(6), type: "paragraph", content: parseInlineRuns(trimmed) }));
  }
  if (inCode && codeLines.length > 0) {
    out.push({ id: newId(6), type: "codeBlock", content: [{ text: codeLines.join("\n") }] });
  }
  return out.length > 0 ? out.slice(0, LIMIT.blocks) : [{ id: newId(6), type: "paragraph", content: [] }];
}

function readTarArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  const field = (o: number, n: number): string => dec.decode(bytes.subarray(o, o + n)).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= bytes.length; ) {
    const name = field(at, 100);
    if (!name) break;
    const prefix = field(at + 345, 155);
    const size = Number.parseInt(field(at + 124, 12).trim() || "0", 8);
    const type = field(at + 156, 1);
    const full = prefix ? `${prefix}/${name}` : name;
    const start = at + 512;
    if (!Number.isFinite(size) || size < 0 || start + size > bytes.length) throw new Error("The tar file is incomplete.");
    if (type === "0" || type === "") out.set(full, bytes.subarray(start, start + size));
    at = start + Math.ceil(size / 512) * 512;
  }
  return out;
}

function sourceText(text: string): string | null {
  if (/^\s*[{[]/.test(text)) return text;
  return /<script\b[^>]*\bid=["']?garden-source["']?[^>]*>([\s\S]*?)<\/script>/i.exec(text)?.[1] ?? null;
}

function avatarOf(x: unknown): Avatar | undefined {
  const a = obj(x);
  if (typeof a.style === "string" && typeof a.seed === "string") return { style: a.style, seed: a.seed };
  const f = obj(a.file);
  if (typeof f.hash === "string" && typeof f.mime === "string" && typeof f.size === "number") {
    return { file: { hash: f.hash, mime: f.mime, size: f.size } };
  }
  return undefined;
}

function inlineFromPersonOs(content: unknown): Run[] {
  if (typeof content === "string") return content ? [{ text: content }] : [];
  if (!Array.isArray(content)) return [];
  const runs: Run[] = [];
  for (const raw of content) {
    const x = obj(raw);
    const st = obj(x.styles);
    if (x.type === "text" && typeof x.text === "string" && x.text !== "") {
      runs.push({
        text: x.text,
        ...(st.bold ? { bold: true as const } : {}),
        ...(st.italic ? { italic: true as const } : {}),
        ...(st.strike ? { strike: true as const } : {}),
        ...(st.code ? { code: true as const } : {}),
      });
    } else if (x.type === "link") {
      const href = cleanHref(x.href);
      for (const r of inlineFromPersonOs(x.content)) runs.push(href ? { ...r, href } : r);
    }
  }
  return runs;
}

function convertPersonOsBlock(
  raw: unknown,
  indent: number,
  ids: Map<unknown, string>,
  skipped: Skipped[],
  newId: (n?: number) => string,
): Block[] {
  const b = obj(raw);
  if (typeof b.type !== "string" || !b.type) return [];
  const p = obj(b.props);
  const at = (x: Block | null): Block[] => (x ? [{ ...x, ...(indent > 0 ? { indent: Math.min(indent, LIMIT.indent) } : {}) }] : []);
  let own: Block | null = null;
  switch (b.type) {
    case "paragraph":
    case "bulletListItem":
    case "numberedListItem":
    case "quote":
      own = { id: newId(6), type: b.type, content: inlineFromPersonOs(b.content) };
      break;
    case "heading":
      own = {
        id: newId(6),
        type: "heading",
        props: { level: Math.min(3, Math.max(1, Number(p.level) || 2)) },
        content: inlineFromPersonOs(b.content),
      };
      break;
    case "checkListItem":
      own = { id: newId(6), type: "checkListItem", props: { checked: !!p.checked }, content: inlineFromPersonOs(b.content) };
      break;
    case "toggleListItem":
      own = { id: newId(6), type: "toggle", content: inlineFromPersonOs(b.content) };
      break;
    case "codeBlock": {
      const code = inlineFromPersonOs(b.content)
        .map((r) => r.text)
        .join("");
      own = { id: newId(6), type: "codeBlock", content: code ? [{ text: code }] : [] };
      break;
    }
    case "divider":
      own = { id: newId(6), type: "divider" };
      break;
    case "pageLink":
      own = ids.has(p.pageId) ? { id: newId(6), type: "pageLink", props: { pageId: ids.get(p.pageId) } } : null;
      break;
    case "video": {
      const url = cleanHref(p.url);
      if (/^https?:\/\//.test(url)) own = { id: newId(6), type: "video", props: { url } };
      else if (p.url) skipped.push("video");
      break;
    }
    case "audio":
    case "file":
      skipped.push(b.type as Skipped);
      break;
    default: {
      const c = inlineFromPersonOs(b.content);
      own = c.length ? { id: newId(6), type: "paragraph", content: c } : null;
    }
  }
  const kids = (Array.isArray(b.children) ? b.children : []).flatMap((c) => convertPersonOsBlock(c, indent + 1, ids, skipped, newId));
  return [...at(own), ...kids];
}

function draftFromPersonOs(input: unknown, currentProfile: Profile, newId: (n?: number) => string): { draft: Draft; skipped: Skipped[] } {
  const list = (Array.isArray(input) ? input : Array.isArray(obj(input).pages) ? obj(input).pages : null) as Obj[] | null;
  if (!list?.length) throw refusal("There are no pages in it.");
  const local = !Array.isArray(input);
  const root = local ? obj(input).rootId : (list.find((p) => p.is_root) || list[0])?.id;
  const ids = new Map<unknown, string>(list.map((p) => [p.id, newId(8)]));
  if (!ids.has(root)) throw refusal("Couldn’t find the home page.");
  const skipped: Skipped[] = [];
  const pages: Record<string, Page> = {};
  for (const p of list.slice(0, LIMIT.pages)) {
    const body = local ? p.blocks : Array.isArray(p.content) ? p.content : obj(p.content).blocks;
    const blocks = (Array.isArray(body) ? body : []).flatMap((b) => convertPersonOsBlock(b, 0, ids, skipped, newId));
    pages[ids.get(p.id) as string] = { title: String(p.title || "").slice(0, LIMIT.title), blocks: blocks.slice(0, LIMIT.blocks) };
  }
  const draft = prune({
    v: 2 as const,
    root: ids.get(root) as string,
    pages,
    style: {},
    rev: 1,
    pubRev: null,
    based: null,
    profile: currentProfile,
    card: {},
    meta: { base: {} },
  });
  return { draft, skipped };
}

export function parseGardenImportBytes(
  bytes: Uint8Array,
  filename: string,
  currentProfile: Profile,
  newId: (n?: number) => string,
): { readonly draft: Draft; readonly skipped: readonly string[] } {
  const dec = new TextDecoder();
  const isTar = /\.tar$/i.test(filename) || dec.decode(bytes.subarray(257, 262)) === "ustar";
  if (isTar) {
    const tar = readTarArchive(bytes);
    const pagesRaw = tar.get("data/pages.json");
    if (!pagesRaw) throw refusal("This isn’t a person-os export. {file} is missing.", { file: "data/pages.json" });
    return draftFromPersonOs(JSON.parse(dec.decode(pagesRaw)), currentProfile, newId);
  }
  const rawText = dec.decode(bytes);
  const embedded = sourceText(rawText);
  if (embedded !== null) {
    let parsed: Obj;
    try {
      parsed = JSON.parse(embedded) as Obj;
    } catch {
      throw refusal("Can’t read this file.");
    }
    const isGardenSrc = parsed.format === GARDEN_SOURCE_FORMAT || parsed.format === "sibian-door";
    if (isGardenSrc) {
      if (typeof parsed.v === "number" && parsed.v > FORMAT_VERSION) {
        throw refusal("This file was exported from a newer version of Garden. Update first.");
      }
      if (!isName(parsed.root) || !parsed.pages || typeof parsed.pages !== "object") {
        throw refusal("This isn’t a valid Garden source file.");
      }
      const srcs = new Map<string, string>();
      const bad = new Set<string>();
      for (const [hash, url] of Object.entries(obj(parsed.files))) {
        const got = isHex64(hash) ? dataUrlBytes(url) : undefined;
        if (got && hexOf(sha256(got.bytes)) === hash) {
          if (got.type.startsWith("image/")) srcs.set(hash, bytesToDataUrl(got.bytes, got.type));
        } else {
          bad.add(hash);
        }
      }
      const rawDraft = draftFrom({
        ...parsed,
        v: 2,
        profile: parsed.v === 2 ? parsed.profile : currentProfile,
        card: avatarOf(obj(parsed.card).avatar) ? { avatar: avatarOf(obj(parsed.card).avatar) } : {},
        style: RETIRED.has(String(obj(parsed.style).theme ?? "")) ? { ...obj(parsed.style), theme: "polis" } : obj(parsed.style),
      });
      if (!rawDraft) throw refusal("This isn’t a valid Garden source file.");
      const hydrateProps = (props: Readonly<Record<string, unknown>> | undefined): Readonly<Record<string, unknown>> | undefined => {
        if (!props) return props;
        const media = typeof props.media === "string" ? props.media : "";
        const inline = media ? srcs.get(media) : undefined;
        if (!inline) return props;
        const { media: _m, src: _s, ...rest } = props;
        return { ...rest, src: inline };
      };
      const pages: Record<string, Page> = {};
      for (const [id, page] of Object.entries(rawDraft.pages)) {
        pages[id] = {
          title: page.title,
          blocks: page.blocks
            .filter((b) => !bad.has(String(obj(b.props).media ?? "")))
            .map((b): Block => {
              if (b.type !== "image" && b.type !== "bookmark") return b;
              const nextProps = hydrateProps(b.props);
              return nextProps !== undefined ? { ...b, props: nextProps } : b;
            }),
        };
      }
      const cover = rawDraft.style.cover;
      let nextStyle: SiteStyle = rawDraft.style;
      if (cover && bad.has(String(cover.media ?? ""))) {
        const { cover: _c, ...rest } = rawDraft.style;
        nextStyle = rest;
      } else if (cover?.media && srcs.has(cover.media)) {
        nextStyle = { ...rawDraft.style, cover: { src: srcs.get(cover.media) as string, w: cover.w, h: cover.h } };
      }
      const home = pages[rawDraft.root];
      if (home && home.title.trim() !== "" && home.blocks.length < LIMIT.blocks) {
        pages[rawDraft.root] = {
          title: "",
          blocks: [{ id: newId(6), type: "heading", props: { level: 1 }, content: [{ text: home.title.trim() }] }, ...home.blocks],
        };
      }
      const clean = prune({ ...rawDraft, pages, style: nextStyle, rev: 1, pubRev: null, based: null });
      return { draft: clean, skipped: [] };
    }
    if (!/\.html?$/i.test(filename)) {
      return draftFromPersonOs(parsed, currentProfile, newId);
    }
    throw refusal("This file wasn’t exported from Garden.");
  }
  if (/\.md$|\.markdown$|\.txt$/i.test(filename)) {
    const rootId = newId(8);
    const title = filename.replace(/\.[^.]+$/, "").slice(0, LIMIT.title);
    const blocks = markdownToBlocks(rawText, newId);
    return {
      draft: {
        v: 2,
        root: rootId,
        pages: { [rootId]: { title: "", blocks } },
        style: { theme: "polis" },
        rev: 1,
        pubRev: null,
        based: null,
        profile: { name: currentProfile.name || title, bio: currentProfile.bio },
        card: {},
        meta: { base: {} },
      },
      skipped: [],
    };
  }
  throw refusal("This file wasn’t exported from Garden.");
}
