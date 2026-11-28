import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

/** Active tab inside the standalone POAP workbench. */
export type PoapTab = "mine" | "all" | "studio";

interface PoapUiState {
  tab: PoapTab;
  editingId: string;
  previewOff: boolean;
}

/** Creates a per-registration UI store for PoapPage. */
export const poapStore = () =>
  defineStore({
    init: (): PoapUiState => ({ tab: "all", editingId: "", previewOff: false }),
    actions: {
      setTab(state, tab: PoapTab) {
        state.tab = tab;
      },
      setEditing(state, editingId: string) {
        state.editingId = editingId;
      },
      setPreviewOff(state, previewOff: boolean) {
        state.previewOff = previewOff;
      },
    },
  });

/** Store props injected into PoapPage by `ctx.slots.register`. */
export interface PoapStoreProps {
  readonly useStore: SourceHook<PoapUiState>;
  readonly actions: {
    readonly setTab: (tab: PoapTab) => void;
    readonly setEditing: (editingId: string) => void;
    readonly setPreviewOff: (previewOff: boolean) => void;
  };
}
