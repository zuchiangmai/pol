import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

export type WhoFilter = "all" | "residents" | "guests" | "seats" | "old";

interface WhoUiState {
  filter: WhoFilter;
  query: string;
}

export const whoStore = () =>
  defineStore({
    init: (): WhoUiState => ({ filter: "all", query: "" }),
    actions: {
      setFilter(state, filter: WhoFilter) {
        state.filter = filter;
      },
      setQuery(state, query: string) {
        state.query = query;
      },
    },
  });

export interface WhoStoreProps {
  readonly useStore: SourceHook<WhoUiState>;
  readonly actions: {
    readonly setFilter: (filter: WhoFilter) => void;
    readonly setQuery: (query: string) => void;
  };
}
