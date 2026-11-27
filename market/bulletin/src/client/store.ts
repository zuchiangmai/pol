import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface BulletinUiState {
  draft: string;
}

/** Creates a per-registration dsh store for BulletinPage. */
export const bulletinStore = () =>
  defineStore({
    init: (): BulletinUiState => ({ draft: "" }),
    actions: {
      setDraft(state, draft: string) {
        state.draft = draft;
      },
    },
  });

/** Store props injected into BulletinPage by `ctx.slots.register`. */
export interface BulletinStoreProps {
  readonly useStore: SourceHook<BulletinUiState>;
  readonly actions: {
    readonly setDraft: (draft: string) => void;
  };
}
