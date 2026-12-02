import { cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { CardFace, CardOverlayState, Names } from "./face.ts";
import { CardPage } from "./page.tsx";
import { CardOverlay, EventPersonItem, GardenCardBar, HallCardPanel } from "./slots.tsx";
import { cardUiStore } from "./store.ts";

export const inject = ["slots", "model.card"];

const CARD_CHILDREN = {
  "card.sections": { kind: "list", scope: "root" },
} as const;

async function copyText(text: string): Promise<boolean> {
  try {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function readAvatar(file: File): Promise<{ readonly bytes: Uint8Array; readonly mime: string }> {
  const buf = await file.arrayBuffer();
  return {
    bytes: new Uint8Array(buf),
    mime: file.type || "image/png",
  };
}

export function apply(ctx: Context): void {
  const model = ctx["model.card"];
  const acts = withSaid(
    {
      saveCard: async (input: Parameters<typeof model.saveCard>[0]): Promise<boolean> => {
        await model.saveCard(input);
        return true;
      },
    },
    "card",
  );

  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const namesNow = (): Names => ({
    of: (did) => nameService()?.of(did) ?? shortName(did),
    handle: (did) => nameService()?.handle(did),
  });
  const names = cell<Names>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));

  const overlay = cell<CardOverlayState>({ viewingDid: null, editing: false });

  const face: CardFace = {
    hooks: {
      cards: model.sources.cards,
      names,
      overlay,
    },
    openCard: (did) => overlay.set({ viewingDid: did, editing: false }),
    openEditor: () => overlay.set({ viewingDid: null, editing: true }),
    closeOverlay: () => overlay.set({ viewingDid: null, editing: false }),
    saveCard: acts.saveCard,
    copyText,
    readAvatar,
  };

  const store = cardUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "card", locale: "card", store, inject: () => face }, CardPage));
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "card", locale: "card", children: CARD_CHILDREN, inject: () => face }, CardOverlay),
  );
  ctx.slots.inject("app-hall.card", () =>
    ctx.slots.register({ name: "app-hall.card", id: "card", order: 0, locale: "card", inject: () => face }, HallCardPanel),
  );
  ctx.slots.inject("events.person", () =>
    ctx.slots.register({ name: "events.person", id: "card", order: 0, locale: "card", inject: () => face }, EventPersonItem),
  );
  ctx.slots.inject("garden.card", () =>
    ctx.slots.register({ name: "garden.card", id: "card", order: 0, locale: "card", inject: () => face }, GardenCardBar),
  );
}
