import type { FormReviewStatus } from "@pol/app-kit";
import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { CurateLog } from "../model.ts";

type CurateCalendarTab = "auto" | "upcoming" | "past";
type CurateLogFilter = CurateLog["kind"] | "all";
type CurateAppFilter = "all" | FormReviewStatus;
type CurateFeedbackFilter = "all" | "has" | "none";

interface CurateUiState {
  inboxQuery: string;
  calendarTab: CurateCalendarTab;
  calendarQuery: string;
  placeDraft: string;
  logFilter: CurateLogFilter;
  logQuery: string;
  appFilter: CurateAppFilter;
  appQuery: string;
  feedbackFilter: CurateFeedbackFilter;
  feedbackQuery: string;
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
      appFilter: "all",
      appQuery: "",
      feedbackFilter: "all",
      feedbackQuery: "",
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
      setAppFilter(state, filter: CurateAppFilter) {
        state.appFilter = filter;
      },
      setAppQuery(state, query: string) {
        state.appQuery = query;
      },
      setFeedbackFilter(state, filter: CurateFeedbackFilter) {
        state.feedbackFilter = filter;
      },
      setFeedbackQuery(state, query: string) {
        state.feedbackQuery = query;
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
    readonly setAppFilter: (filter: CurateAppFilter) => void;
    readonly setAppQuery: (query: string) => void;
    readonly setFeedbackFilter: (filter: CurateFeedbackFilter) => void;
    readonly setFeedbackQuery: (query: string) => void;
  };
}
