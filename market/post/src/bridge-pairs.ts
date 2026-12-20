import { parseRef, ref } from "@pol/app-kit";
import { type MaterialItem, materialEvent, type PostDraft, resolvedMaterialWorkKind, type SocialPlatform } from "./model.ts";

export const ARTICLE_TARGET_ERROR = "Choose a platform that supports articles.";

export function isRecapDraft(
  draft: {
    readonly id: string;
    readonly workKind?: PostDraft["workKind"] | undefined;
    readonly format?: PostDraft["format"] | undefined;
    readonly from?: readonly string[] | undefined;
  },
  materials?: readonly MaterialItem[],
): boolean {
  if (draft.workKind === "article" || draft.workKind === "transcript" || draft.workKind === "text") return false;
  if (draft.workKind === "recap" || /^recap-[0-9a-fA-F]+(?:-|$)/.test(draft.id)) return true;
  if (!materials?.length || !draft.from?.length) return false;
  const fromSet = new Set(draft.from);
  return materials.some(
    (m) => (fromSet.has(m.ref) || fromSet.has(m.id)) && (m.workKind === "recap" || resolvedMaterialWorkKind(m) === "recap"),
  );
}

export function supportsDraft(draft: PostDraft, platform: SocialPlatform, materials?: readonly MaterialItem[]): boolean {
  if (isRecapDraft(draft, materials)) return platform === "x";
  const info = recapEdition(draft);
  return platform === "x" || (!info.edition && !info.lang);
}

export interface RecapEdition {
  readonly edition?: "story" | "manuscript";
  readonly lang?: string;
  readonly pairedDraftId?: string;
}

export function availableDrafts(drafts: readonly PostDraft[]): Map<string, PostDraft> {
  return new Map(
    drafts
      .filter(
        (d) =>
          !d.withdrawn &&
          (d.title?.trim() ||
            d.segments.some((s) => s.text.trim() || s.media.length) ||
            d.blocks?.some((b) => b.text?.trim() || b.media || b.gallery?.length)),
      )
      .map((draft) => [draft.id, draft]),
  );
}

export function recapEdition(draft: PostDraft, drafts?: ReadonlyMap<string, PostDraft>): RecapEdition {
  if (draft.format !== "article" || !isRecapDraft(draft)) return {};
  const legacy = /^(recap-[0-9a-fA-F]+)-(story|manuscript)$/.exec(draft.id);
  if (legacy) {
    const edition = legacy[2] === "story" ? "story" : "manuscript";
    const peer = drafts?.get(`${legacy[1]}-${edition === "story" ? "manuscript" : "story"}`);
    if (
      peer?.format !== "article" ||
      !isRecapDraft(peer) ||
      !draft.event ||
      draft.event !== peer.event ||
      !draft.from?.length ||
      draft.from.length !== peer.from?.length ||
      !draft.from.every((r, i) => r && r === peer.from?.[i])
    )
      return { edition, ...(draft.lang ? { lang: draft.lang } : {}) };
    return { edition, ...(draft.lang ? { lang: draft.lang } : {}), pairedDraftId: peer.id };
  }
  const byLang = /^(recap-[0-9a-fA-F]+)-([A-Za-z][A-Za-z0-9-]*)$/.exec(draft.id);
  if (!byLang) return draft.lang ? { lang: draft.lang } : {};
  const prefix = `${byLang[1]}-`;
  const lang = draft.lang || byLang[2] || "";
  if (!drafts) return { lang };
  for (const peer of drafts.values()) {
    if (peer.id === draft.id || peer.format !== "article" || !isRecapDraft(peer) || !peer.id.startsWith(prefix)) continue;
    if (
      !draft.event ||
      draft.event !== peer.event ||
      !draft.from?.length ||
      draft.from.length !== peer.from?.length ||
      !draft.from.every((r, i) => r && r === peer.from?.[i])
    )
      continue;
    return { lang, pairedDraftId: peer.id };
  }
  return { lang };
}

export function archivePairs(materials: readonly MaterialItem[], articleIds: ReadonlySet<string>): ReadonlyMap<string, string> {
  const events = new Map<string, { decks: MaterialItem[]; notes: Map<string, MaterialItem> }>();
  for (const item of materials) {
    const event = materialEvent(item);
    if (!event || !articleIds.has(item.ref)) continue;
    const group = events.get(event) ?? { decks: [], notes: new Map<string, MaterialItem>() };
    if (item.deck || item.article?.deckRef) group.decks.push(item);
    else if (item.kind === "text" && !item.article && !item.publication) group.notes.set(item.ref, item);
    events.set(event, group);
  }
  const pairs = new Map<string, string>();
  for (const { decks, notes } of events.values()) {
    for (const deck of decks) {
      const targetRef = deck.article?.deckRef ?? deck.ref;
      const owner = parseRef(targetRef);
      const windowId = owner?.key.match(/^venue-deck-(.+)$/)?.[1];
      let note: MaterialItem | undefined;
      if (owner && windowId) {
        note = notes.get(ref(owner.by, `venue-note-${windowId}`));
      } else if (decks.length === 1 && notes.size === 1) {
        note = notes.values().next().value;
        if (note && parseRef(note.ref)?.key.startsWith("venue-note-")) continue;
      }
      if (!note || (deck.authorDid && note.authorDid && deck.authorDid !== note.authorDid)) continue;
      if (owner?.by !== parseRef(note.ref)?.by) continue;
      pairs.set(deck.ref, note.ref);
      pairs.set(note.ref, deck.ref);
    }
  }
  return pairs;
}
