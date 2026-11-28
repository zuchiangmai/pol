import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { CurateLog } from "../model.ts";

type CurateCalendarTab = "auto" | "upcoming" | "past";
type CurateLogFilter = CurateLog["kind"] | "all";

interface CurateUiState {
  inboxQuery: string;
  calendarTab: CurateCalendarTab;
  calendarQuery: string;
  placeDraft: string;
  logFilter: CurateLogFilter;
  logQuery: string;
}

/** Creates a per-registration dsh store for CuratePage. */
export const curateStore = () =>
  defineStore({
    init: (): CurateUiState => ({
      inboxQuery: "",
      calendarTab: "auto",
      calendarQuery: "",
      placeDraft: "",
      logFilter: "all",
      logQuery: "",
    }),
    actions: {
      setInboxQuery(state, query: string) {
        state.inboxQuery = query;
      },
      setCalendarTab(state, tab: CurateCalendarTab) {
        state.calendarTab = tab;
      },
      setCalendarQuery(state, query: string) {
        state.calendarQuery = query;
      },
      setPlaceDraft(state, text: string) {
        state.placeDraft = text;
      },
      setLogFilter(state, filter: CurateLogFilter) {
        state.logFilter = filter;
      },
      setLogQuery(state, query: string) {
        state.logQuery = query;
      },
    },
  });

/** Store props injected into CuratePage by `ctx.slots.register`. */
export interface CurateStoreProps {
  readonly useStore: SourceHook<CurateUiState>;
  readonly actions: {
    readonly setInboxQuery: (query: string) => void;
    readonly setCalendarTab: (tab: CurateCalendarTab) => void;
    readonly setCalendarQuery: (query: string) => void;
    readonly setPlaceDraft: (text: string) => void;
    readonly setLogFilter: (filter: CurateLogFilter) => void;
    readonly setLogQuery: (query: string) => void;
  };
}
