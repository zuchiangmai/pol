import { parseRef, ref } from "@pol/app-kit";
import { type MaterialItem, materialEvent, type PostDraft, type SocialPlatform } from "./model.ts";

export const ARTICLE_TARGET_ERROR = "Choose a platform that supports articles.";

export function supportsDraft(draft: PostDraft, platform: SocialPlatform): boolean {
  return platform === "x" || !recapEdition(draft).edition;
}

export interface RecapEdition {
  readonly edition?: "story" | "manuscript";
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
  const match = /^(recap-[0-9a-fA-F]+)-(story|manuscript)$/.exec(draft.id);
  if (!match || draft.format !== "article") return {};
  const edition = match[2] === "story" ? "story" : "manuscript";
  const peer = drafts?.get(`${match[1]}-${edition === "story" ? "manuscript" : "story"}`);
  if (
    peer?.format !== "article" ||
    !draft.event ||
    draft.event !== peer.event ||
    !draft.from?.length ||
    draft.from.length !== peer.from?.length ||
    !draft.from.every((ref, i) => ref && ref === peer.from?.[i])
  )
    return { edition };
  return { edition, pairedDraftId: peer.id };
}

export function archivePairs(materials: readonly MaterialItem[], articleIds: ReadonlySet<string>): ReadonlyMap<string, string> {
  const events = new Map<string, { decks: MaterialItem[]; notes: Map<string, MaterialItem> }>();
  for (const item of materials) {
    const event = materialEvent(item);
    if (!event || !articleIds.has(item.ref)) continue;
    const group = events.get(event) ?? { decks: [], notes: new Map<string, MaterialItem>() };
    if (item.deck) group.decks.push(item);
    else if (item.kind === "text") group.notes.set(item.ref, item);
    events.set(event, group);
  }
  const pairs = new Map<string, string>();
  for (const { decks, notes } of events.values()) {
    for (const deck of decks) {
      const owner = parseRef(deck.ref);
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
