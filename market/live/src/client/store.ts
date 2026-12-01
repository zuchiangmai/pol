import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface LiveUiState {
  drafts: Record<string, string>;
  peekHidden: Record<string, boolean>;
  openView: Record<string, Open | null>;
  viewMode: Record<string, Mode>;
  tabs: Record<string, "flow" | "views">;
  shows: Record<string, Show>;
  started: Record<string, boolean>;
  replies: Record<string, string>;
  aims: Record<string, string>;
  picks: Record<string, string>;
}

/** How 观点 draws the room's views: bubbles sized by their people, or a wall of notes with a column a view. */
export type Mode = "bubbles" | "wall";

/** What 观点 has open: one view (its id), the thoughts that fit no view ("loose"), or the questions and chat ("off"). */
export type Open = number | "loose" | "off";

/** Which thoughts the 想法 tab lists: everyone's, the person's own, or those hidden (for those who moderate). */
export type Show = "all" | "mine" | "hidden";

/** Creates a per-registration dsh store for LivePage. */
export const liveStore = () =>
  defineStore({
    init: (): LiveUiState => ({
      drafts: {},
      peekHidden: {},
      openView: {},
      viewMode: {},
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
      setOpenView(state, eventId: string, open: Open | null) {
        state.openView[eventId] = open;
      },
      setViewMode(state, eventId: string, mode: Mode) {
        state.viewMode[eventId] = mode;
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
    /** Opens one view, or the thoughts set aside, on 观点; null goes back to all of them. */
    readonly setOpenView: (eventId: string, open: Open | null) => void;
    /** How 观点 draws this event's views, remembered for the event. */
    readonly setViewMode: (eventId: string, mode: Mode) => void;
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
