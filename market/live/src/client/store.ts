import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface LiveUiState {
  drafts: Record<string, string>;
  peekHidden: Record<string, boolean>;
  openViews: Record<string, boolean>;
  tabs: Record<string, "flow" | "views">;
  shows: Record<string, Show>;
  started: Record<string, boolean>;
  replies: Record<string, string>;
  aims: Record<string, string>;
  picks: Record<string, string>;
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
      started: {},
      replies: {},
      aims: {},
      picks: {},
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
      start(state, eventId: string) {
        state.started[eventId] = true;
      },
      setReply(state, eventId: string, thought: string) {
        state.replies[eventId] = thought;
      },
      setAim(state, eventId: string, thought: string) {
        state.aims[eventId] = thought;
      },
      setPick(state, eventId: string, thought: string) {
        state.picks[eventId] = thought;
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
    /** The person read the room's primer and pressed 开始写: the box to write in shows, until the page is reloaded. */
    readonly start: (eventId: string) => void;
    /** Opens the box to answer `thought` under it ("" closes it); one at a time in a room. */
    readonly setReply: (eventId: string, thought: string) => void;
    /** Asks 想法 to bring `thought` into view ("" once it has). */
    readonly setAim: (eventId: string, thought: string) => void;
    /** Those who moderate are picking the thought that `thought` repeats; "" when not. */
    readonly setPick: (eventId: string, thought: string) => void;
  };
}
