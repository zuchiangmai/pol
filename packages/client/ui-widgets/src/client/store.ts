import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface DeskUiState {
  page: number;
  query: string;
  editing: boolean;
  adding: boolean;
}

/**
 * Creates the store of the home of cards, one per registration: the page the person is on, what they search the library for, and
 * whether they edit the home and have its sheet of widgets open.
 */
export const deskStore = () =>
  defineStore({
    init: (): DeskUiState => ({ page: 0, query: "", editing: false, adding: false }),
    actions: {
      setPage(state, page: number) {
        state.page = page;
      },
      setQuery(state, query: string) {
        state.query = query;
      },
      setEditing(state, editing: boolean) {
        state.editing = editing;
        if (!editing) state.adding = false;
      },
      setAdding(state, adding: boolean) {
        state.adding = adding;
      },
    },
  });

/** Store props injected into DeskPage and WideDeskPage by `ctx.slots.register`. */
export interface DeskStoreProps {
  readonly useStore: SourceHook<DeskUiState>;
  readonly actions: {
    readonly setPage: (page: number) => void;
    readonly setQuery: (query: string) => void;
    readonly setEditing: (editing: boolean) => void;
    readonly setAdding: (adding: boolean) => void;
  };
}
