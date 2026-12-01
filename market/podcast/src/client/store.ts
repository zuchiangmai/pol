import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

type PodcastPane = "edit" | "transcript" | "assets" | "suggest" | "info";
type PodcastCenterTab = "marks" | "transcript";
type PodcastSide = "suggest" | "info";

interface PodcastUiState {
  showOpen: boolean;
  roomOpen: boolean;
  pane: PodcastPane;
  centerTab: PodcastCenterTab;
  side: PodcastSide;
  kitSlot: "intro" | "outro";
}

/** Creates a per-registration dsh store for PodcastPage. */
export const podcastStore = () =>
  defineStore({
    init: (): PodcastUiState => ({
      showOpen: false,
      roomOpen: false,
      pane: "edit",
      centerTab: "marks",
      side: "suggest",
      kitSlot: "intro",
    }),
    actions: {
      setShowOpen(state, open: boolean) {
        state.showOpen = open;
      },
      setRoomOpen(state, open: boolean) {
        state.roomOpen = open;
      },
      setPane(state, pane: PodcastPane) {
        state.pane = pane;
        if (pane === "suggest" || pane === "info") state.side = pane;
        if (pane === "transcript") state.centerTab = "transcript";
        else if (pane === "edit") state.centerTab = "marks";
      },
      setCenterTab(state, tab: PodcastCenterTab) {
        state.centerTab = tab;
        if (tab === "transcript") state.pane = "transcript";
        else if (state.pane === "transcript") state.pane = "edit";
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
    readonly setRoomOpen: (open: boolean) => void;
    readonly setPane: (pane: PodcastPane) => void;
    readonly setCenterTab: (tab: PodcastCenterTab) => void;
    readonly setSide: (side: PodcastSide) => void;
    readonly setKitSlot: (slot: "intro" | "outro") => void;
  };
}
