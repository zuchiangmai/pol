import { presentationFile, presentationLink } from "@pol/app-kit";
import type { Archive, Block, Chan } from "./model.ts";

function visible(w: Archive, id: string | undefined): Block | undefined {
  const b = id ? w.blocks.get(id) : undefined;
  return b?.may.see ? b : undefined;
}

function published(b: Block | undefined): b is Block {
  return b !== undefined && b.state === "open" && !b.private && !b.waiting;
}

function canUpload(w: Archive, c: Chan | undefined): boolean {
  return !w.closed && c?.kind === "event" && !!c.ev && c.ev.state !== "cancelled" && c.may.add;
}

export function eventBlocks(w: Archive, c: Chan | undefined) {
  const all = c?.kind === "event" ? c.list.map((x) => visible(w, x.block)).filter((b): b is Block => b !== undefined) : [];
  return {
    items: all.filter(published),
    waiting: all.filter((b) => b.waiting && b.by !== w.me && b.may.open).length,
    uploads: canUpload(w, c),
  };
}

export function materialKind(b: Block) {
  if (b.kind === "link" && presentationLink(b.url)) return "deck";
  if (
    b.kind === "file" &&
    b.files?.some((f) => {
      const format = presentationFile(f);
      return format === "pdf" ? /\b(?:slides?|presentation|deck)\b|课件|幻灯片/iu.test(`${b.title} ${f.name}`) : !!format;
    })
  )
    return "deck";
  return b.kind;
}

export function hasArticle(b: Block) {
  return b.kind === "recap" || b.kind === "article" || (b.kind === "deck" && Boolean(b.articles?.size || b.articleCredits?.size));
}

function sourcesFor(items: readonly Block[]) {
  if (!items.length) return "empty";
  if (items.some(hasArticle)) return "article";
  const recording = items.some((b) => b.kind === "audio" && b.reel?.state !== "recording");
  const slides = items.some((b) => materialKind(b) === "deck");
  if (recording && slides) return "pair";
  if (recording) return "recording";
  return slides ? "slides" : "other";
}

export function eventMaterialsOf(w: Archive) {
  const flags = new Map<string, { readonly sources: ReturnType<typeof sourcesFor>; readonly canUpload: boolean }>();
  if (!w.read || w.closed) return flags;
  for (const c of w.chans.values()) {
    if (c.kind !== "event" || !c.ev || c.ev.state === "cancelled") continue;
    const { items, uploads } = eventBlocks(w, c);
    if (items.length || uploads) flags.set(c.ref, { sources: sourcesFor(items), canUpload: uploads });
  }
  return flags;
}
