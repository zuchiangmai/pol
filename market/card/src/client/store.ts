import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface CardUiState {
  editing: boolean;
}

/** Store props injected into `CardPage` by dsh's per-registration store. */
export interface CardStoreProps {
  readonly useStore: SourceHook<CardUiState>;
  readonly actions: {
    setEditing(on: boolean): void;
  };
}

/** Creates a per-registration dsh UI store for the Namecard page. */
export const cardUiStore = () =>
  defineStore({
    init: (): CardUiState => ({
      editing: false,
    }),
    actions: {
      setEditing(state, on: boolean) {
        state.editing = on;
      },
    },
  });
