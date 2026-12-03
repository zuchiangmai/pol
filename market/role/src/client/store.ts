import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

/** Active section tab inside `@pol-market/role`. */
export type RoleTabKey = "badges" | "cohorts";

interface RoleUiState {
  tab: RoleTabKey;
}

/** Creates a per-registration dsh store for `@pol-market/role`. */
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

/** Store props injected into `RolePage` by `ctx.slots.register`. */
export interface RoleStoreProps {
  readonly useStore?: SourceHook<RoleUiState>;
  readonly actions?: {
    readonly setTab: (tab: RoleTabKey) => void;
  };
}
