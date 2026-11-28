import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

type PodcastPane = "edit" | "assets" | "suggest" | "info";
type PodcastSide = "suggest" | "info";

interface PodcastUiState {
  showOpen: boolean;
  pane: PodcastPane;
  side: PodcastSide;
  kitSlot: "intro" | "outro";
}

/** Creates a per-registration dsh store for PodcastPage. */
export const podcastStore = () =>
  defineStore({
    init: (): PodcastUiState => ({
      showOpen: false,
      pane: "edit",
      side: "suggest",
      kitSlot: "intro",
    }),
    actions: {
      setShowOpen(state, open: boolean) {
        state.showOpen = open;
      },
      setPane(state, pane: PodcastPane) {
        state.pane = pane;
        if (pane === "suggest" || pane === "info") state.side = pane;
      },
      setSide(state, side: PodcastSide) {
        state.side = side;
      },
      setKitSlot(state, slot: "intro" | "outro") {
        state.kitSlot = slot;
      },
    },
  });

/** Store props injected into PodcastPage by `ctx.slots.register`. */
export interface PodcastStoreProps {
  readonly useStore: SourceHook<PodcastUiState>;
  readonly actions: {
    readonly setShowOpen: (open: boolean) => void;
    readonly setPane: (pane: PodcastPane) => void;
    readonly setSide: (side: PodcastSide) => void;
    readonly setKitSlot: (slot: "intro" | "outro") => void;
  };
}
