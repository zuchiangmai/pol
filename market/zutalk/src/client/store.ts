import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { AccountFilter, CaptionLanes } from "../model.ts";

export interface ZutalkUiState {
  query: string;
  accountFilter: AccountFilter;
  expandedDid: string;
  dollars: string;
  days: number;
  lanes: CaptionLanes;
}

/** Creates a per-registration dsh store for ZutalkPage. */
export const zutalkStore = () =>
  defineStore({
    init: (): ZutalkUiState => ({
      query: "",
      accountFilter: "all",
      expandedDid: "",
      dollars: "10",
      days: 90,
      lanes: 1,
    }),
    actions: {
      setQuery(state, query: string) {
        state.query = query;
      },
      setAccountFilter(state, accountFilter: AccountFilter) {
        state.accountFilter = accountFilter;
      },
      setExpandedDid(state, expandedDid: string) {
        state.expandedDid = expandedDid;
      },
      setDollars(state, dollars: string) {
        state.dollars = dollars;
      },
      setDays(state, days: number) {
        state.days = days;
      },
      setLanes(state, lanes: CaptionLanes) {
        state.lanes = lanes;
      },
    },
  });

/** Store props injected into ZutalkPage by `ctx.slots.register`. */
export interface ZutalkStoreProps {
  readonly useStore: SourceHook<ZutalkUiState>;
  readonly actions: {
    readonly setQuery: (query: string) => void;
    readonly setAccountFilter: (accountFilter: AccountFilter) => void;
    readonly setExpandedDid: (expandedDid: string) => void;
    readonly setDollars: (dollars: string) => void;
    readonly setDays: (days: number) => void;
    readonly setLanes: (lanes: CaptionLanes) => void;
  };
}
