import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface CardUiState {
  editing: boolean;
  previewing: boolean;
}

/** Store props injected into `CardPage` by dsh's per-registration store. */
export interface CardStoreProps {
  readonly useStore: SourceHook<CardUiState>;
  readonly actions: {
    setEditing(on: boolean): void;
    setPreviewing(on: boolean): void;
  };
}

/** Creates a per-registration dsh UI store for the Namecard page. */
export const cardUiStore = () =>
  defineStore({
    init: (): CardUiState => ({
      editing: false,
      previewing: false,
    }),
    actions: {
      setEditing(state, on: boolean) {
        state.editing = on;
      },
      setPreviewing(state, on: boolean) {
        state.previewing = on;
      },
    },
  });
