import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface LiveUiState {
  drafts: Record<string, string>;
  peekHidden: Record<string, boolean>;
  openViews: Record<string, boolean>;
  tabs: Record<string, "flow" | "views">;
  shows: Record<string, Show>;
}

/** Which thoughts the 想法 tab lists: everyone's, the person's own, or those hidden (for those who moderate). */
export type Show = "all" | "mine" | "hidden";

/** Creates a per-registration dsh store for LivePage. */
export const liveStore = () =>
  defineStore({
    init: (): LiveUiState => ({
      drafts: {},
      peekHidden: {},
      openViews: {},
      tabs: {},
      shows: {},
    }),
    actions: {
      setDraft(state, eventId: string, text: string) {
        state.drafts[eventId] = text;
      },
      togglePeekHidden(state, eventId: string) {
        state.peekHidden[eventId] = !state.peekHidden[eventId];
      },
      toggleView(state, eventId: string, viewId: number) {
        const key = `${eventId}:${viewId}`;
        state.openViews[key] = !state.openViews[key];
      },
      setTab(state, eventId: string, tab: "flow" | "views") {
        state.tabs[eventId] = tab;
      },
      setShow(state, eventId: string, show: Show) {
        state.shows[eventId] = show;
      },
    },
  });

/** Store props injected into LivePage by `ctx.slots.register`. */
export interface LiveStoreProps {
  readonly useStore: SourceHook<LiveUiState>;
  readonly actions: {
    readonly setDraft: (eventId: string, text: string) => void;
    readonly togglePeekHidden: (eventId: string) => void;
    readonly toggleView: (eventId: string, viewId: number) => void;
    readonly setTab: (eventId: string, tab: "flow" | "views") => void;
    readonly setShow: (eventId: string, show: Show) => void;
  };
}
