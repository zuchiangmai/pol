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

export type Mode = "bubbles" | "wall";

export type Open = number | "loose" | "off";

export type Show = "all" | "mine" | "hidden";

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

export interface LiveStoreProps {
  readonly useStore: SourceHook<LiveUiState>;
  readonly actions: {
    readonly setDraft: (eventId: string, text: string) => void;
    readonly togglePeekHidden: (eventId: string) => void;
    readonly setOpenView: (eventId: string, open: Open | null) => void;
    readonly setViewMode: (eventId: string, mode: Mode) => void;
    readonly setTab: (eventId: string, tab: "flow" | "views") => void;
    readonly setShow: (eventId: string, show: Show) => void;
    readonly start: (eventId: string) => void;
    readonly setReply: (eventId: string, thought: string) => void;
    readonly setAim: (eventId: string, thought: string) => void;
    readonly setPick: (eventId: string, thought: string) => void;
  };
}
