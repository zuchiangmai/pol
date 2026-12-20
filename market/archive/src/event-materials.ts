import { classifyCreatorRole, classifyDocumentRole, presentationLink } from "@pol/app-kit";
import type { ArcBlock, Archive, Block, Chan } from "./model.ts";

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
  const all =
    c?.kind === "event" ? c.list.map((x) => visible(w, x.block)).filter((b): b is Block => b !== undefined && !b.supersededBy) : [];
  return {
    items: all.filter(published),
    waiting: all.filter((b) => b.waiting && b.by !== w.me && b.may.open).length,
    uploads: canUpload(w, c),
  };
}

export function eventRecaps(items: readonly Block[], channel: string, order: readonly string[] = []) {
  const works = new Map<string, Block>();
  for (const b of items) {
    if (b.kind !== "recap" || b.missingEvent || (b.event && b.event !== channel) || b.pending) continue;
    const pending = [...(b.articleCredits ?? [])].filter(([, credit]) => credit.pending);
    if (!pending.length) {
      works.set(b.id, b);
      continue;
    }
    const articleCredits = new Map(b.articleCredits);
    const articles = new Map(b.articles);
    for (const [key] of pending) {
      articleCredits.delete(key);
      articles.delete(key);
    }
    if (articleCredits.size) works.set(b.id, { ...b, articles, articleCredits });
  }
  return [...works.values()]
    .map((block) => {
      const editions = [...(block.articleCredits?.values() ?? [])];
      const people = editions.length
        ? editions.flatMap((e) => e.declaredCredits?.creator ?? [])
        : (block.declaredCredits?.creator ?? block.creator ?? []);
      const speakers = new Set(people.filter((p) => classifyCreatorRole(p.roleName) === "speaker").map((p) => p.did));
      const [speaker] = speakers;
      const rank = speaker && speakers.size === 1 ? order.indexOf(speaker) : -1;
      const slot = rank >= 0 && speaker && rank === order.lastIndexOf(speaker) ? rank : order.length;
      const times = editions.flatMap((e) => (e.at !== undefined && Number.isFinite(e.at) ? [e.at] : []));
      return { block, slot, published: times.length ? Math.min(...times) : block.at };
    })
    .sort((a, b) => a.slot - b.slot || b.published - a.published || a.block.id.localeCompare(b.block.id));
}

export function isSlidesFileBlock(b: Pick<ArcBlock, "kind" | "title" | "files" | "pages" | "w" | "h" | "docRole">): boolean {
  if (b.kind !== "file") return false;
  return Boolean(
    b.files?.some(
      (f) =>
        classifyDocumentRole({
          title: b.title,
          fileName: f.name,
          mime: f.type,
          pages: b.pages,
          width: b.w,
          height: b.h,
          explicitRole: b.docRole,
        }) === "slides",
    ),
  );
}

export function materialKind(b: Block) {
  if (b.kind === "link" && presentationLink(b.url)) return "deck";
  if (isSlidesFileBlock(b)) return "deck";
  return b.kind;
}

export function hasArticle(b: Block) {
  return b.kind === "recap" || b.kind === "article";
}

function hasRecap(b: Block) {
  return b.kind === "recap" || (b.kind === "deck" && Boolean(b.articles?.size || b.articleCredits?.size));
}

function sourcesFor(items: readonly Block[]) {
  if (!items.length) return "empty";
  if (items.some(hasRecap)) return "article";
  const hasReplay = items.some((b) => b.kind === "deck" && Boolean(b.take));
  const recording = hasReplay || items.some((b) => b.kind === "audio" && b.reel?.state !== "recording");
  const slides = items.some((b) => materialKind(b) === "deck");
  if (recording && slides) return "pair";
  if (recording) return "recording";
  return slides ? "slides" : "other";
}

export function eventMaterialsOf(w: Archive) {
  const flags = new Map<
    string,
    {
      readonly sources: ReturnType<typeof sourcesFor>;
      readonly canUpload: boolean;
      readonly hasReplay?: boolean;
      readonly canPairReplay?: boolean;
    }
  >();
  if (!w.read || w.closed) return flags;
  for (const c of w.chans.values()) {
    if (c.kind !== "event" || !c.ev || c.ev.state === "cancelled") continue;
    const { items, uploads } = eventBlocks(w, c);
    if (items.length || uploads) {
      const hasReplay = items.some((b) => b.kind === "deck" && Boolean(b.take));
      const rawSlides = items.some((b) => (b.kind === "file" && materialKind(b) === "deck") || (b.kind === "deck" && !b.take));
      const hasRecording = items.some((b) => b.kind === "audio" && b.reel?.state !== "recording");
      const canPairReplay = !hasReplay && rawSlides && hasRecording;
      flags.set(c.ref, {
        sources: sourcesFor(items),
        canUpload: uploads,
        ...(hasReplay ? { hasReplay: true } : {}),
        ...(canPairReplay ? { canPairReplay: true } : {}),
      });
    }
  }
  return flags;
}
