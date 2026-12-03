import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { AccountFilter, CaptionLanes, ZutalkView } from "../model.ts";

export interface ZutalkUiState {
  view: ZutalkView | null;
  query: string;
  accountFilter: AccountFilter;
  inspectorDid: string;
  grantHours: string;
  days: number;
  lanes: CaptionLanes;
}

/** Creates a per-registration dsh store for ZutalkPage. */
export const zutalkStore = () =>
  defineStore({
    init: (): ZutalkUiState => ({
      view: null,
      query: "",
      accountFilter: "all",
      inspectorDid: "",
      grantHours: "20",
      days: 90,
      lanes: 1,
    }),
    actions: {
      setView(state, view: ZutalkView | null) {
        state.view = view;
      },
      setQuery(state, query: string) {
        state.query = query;
      },
      setAccountFilter(state, accountFilter: AccountFilter) {
        state.accountFilter = accountFilter;
      },
      setInspectorDid(state, inspectorDid: string) {
        state.inspectorDid = inspectorDid;
      },
      setGrantHours(state, grantHours: string) {
        state.grantHours = grantHours;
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
    readonly setView: (view: ZutalkView | null) => void;
    readonly setQuery: (query: string) => void;
    readonly setAccountFilter: (accountFilter: AccountFilter) => void;
    readonly setInspectorDid: (inspectorDid: string) => void;
    readonly setGrantHours: (grantHours: string) => void;
    readonly setDays: (days: number) => void;
    readonly setLanes: (lanes: CaptionLanes) => void;
  };
}
