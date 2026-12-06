import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface DeskUiState {
  page: number;
  query: string;
  editing: boolean;
  adding: boolean;
}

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

export interface DeskStoreProps {
  readonly useStore: SourceHook<DeskUiState>;
  readonly actions: {
    readonly setPage: (page: number) => void;
    readonly setQuery: (query: string) => void;
    readonly setEditing: (editing: boolean) => void;
    readonly setAdding: (adding: boolean) => void;
  };
}
