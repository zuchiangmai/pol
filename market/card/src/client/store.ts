import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface CardUiState {
  editing: boolean;
}

export interface CardStoreProps {
  readonly useStore: SourceHook<CardUiState>;
  readonly actions: {
    setEditing(on: boolean): void;
  };
}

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
