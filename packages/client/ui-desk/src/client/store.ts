import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface DeskUiState {
  page: number;
  query: string;
}

/** Creates the desktop's store, one per registration: the page the person is on and what they search the library for. */
export const deskStore = () =>
  defineStore({
    init: (): DeskUiState => ({ page: 0, query: "" }),
    actions: {
      setPage(state, page: number) {
        state.page = page;
      },
      setQuery(state, query: string) {
        state.query = query;
      },
    },
  });

/** Store props injected into DeskPage by `ctx.slots.register`. */
export interface DeskStoreProps {
  readonly useStore: SourceHook<DeskUiState>;
  readonly actions: {
    readonly setPage: (page: number) => void;
    readonly setQuery: (query: string) => void;
  };
}
