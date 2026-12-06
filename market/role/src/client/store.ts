import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

type RoleTabKey = "badges" | "cohorts";

interface RoleUiState {
  tab: RoleTabKey;
}

export const roleStore = () =>
  defineStore({
    init: (): RoleUiState => ({
      tab: "badges",
    }),
    actions: {
      setTab(state, tab: RoleTabKey) {
        state.tab = tab;
      },
    },
  });

export interface RoleStoreProps {
  readonly useStore?: SourceHook<RoleUiState>;
  readonly actions?: {
    readonly setTab: (tab: RoleTabKey) => void;
  };
}
