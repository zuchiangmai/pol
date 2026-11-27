import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface LiveUiState {
  drafts: Record<string, string>;
  peekHidden: Record<string, boolean>;
  openViews: Record<string, boolean>;
}

/** Creates a per-registration dsh store for LivePage. */
export const liveStore = () =>
  defineStore({
    init: (): LiveUiState => ({
      drafts: {},
      peekHidden: {},
      openViews: {},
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
    },
  });

/** Store props injected into LivePage by `ctx.slots.register`. */
export interface LiveStoreProps {
  readonly useStore: SourceHook<LiveUiState>;
  readonly actions: {
    readonly setDraft: (eventId: string, text: string) => void;
    readonly togglePeekHidden: (eventId: string) => void;
    readonly toggleView: (eventId: string, viewId: number) => void;
  };
}
