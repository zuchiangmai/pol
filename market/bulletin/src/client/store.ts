import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface BulletinUiState {
  draft: string;
}

export const bulletinStore = () =>
  defineStore({
    init: (): BulletinUiState => ({ draft: "" }),
    actions: {
      setDraft(state, draft: string) {
        state.draft = draft;
      },
    },
  });

export interface BulletinStoreProps {
  readonly useStore: SourceHook<BulletinUiState>;
  readonly actions: {
    readonly setDraft: (draft: string) => void;
  };
}
