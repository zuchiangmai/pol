import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface FeedUiState {
  scroll: number;
}

export const feedStore = () =>
  defineStore({
    init: (): FeedUiState => ({ scroll: 0 }),
    actions: {
      keepScroll(state, scroll: number) {
        state.scroll = scroll;
      },
    },
  });

export interface FeedStoreProps {
  readonly useStore: SourceHook<FeedUiState>;
  readonly actions: {
    readonly keepScroll: (scroll: number) => void;
  };
}
