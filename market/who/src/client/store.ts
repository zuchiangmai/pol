import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

/** Which people the list shows. */
export type WhoFilter = "all" | "residents" | "seats" | "old";

interface WhoUiState {
  filter: WhoFilter;
  query: string;
}

/** Creates a per-registration dsh store for WhoPage: the filter and the search, kept while the person moves between people. */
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

/** Store props injected into WhoPage by `ctx.slots.register`. */
export interface WhoStoreProps {
  readonly useStore: SourceHook<WhoUiState>;
  readonly actions: {
    readonly setFilter: (filter: WhoFilter) => void;
    readonly setQuery: (query: string) => void;
  };
}
