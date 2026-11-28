import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

type SolaSectionTab = "" | "out" | "in" | "who";

interface SolaUiState {
  draftGroup: string;
  draftOn: boolean;
  dirty: boolean;
  tab: SolaSectionTab;
  day: string;
}

/** Creates a per-registration dsh store for Social Layer's views. */
export const solaStore = () =>
  defineStore({
    init: (): SolaUiState => ({
      draftGroup: "",
      draftOn: false,
      dirty: false,
      tab: "",
      day: "",
    }),
    actions: {
      editBind(state, group: string, on: boolean) {
        state.draftGroup = group;
        state.draftOn = on;
        state.dirty = true;
      },
      resetBind(state) {
        state.dirty = false;
      },
      setTab(state, tab: SolaSectionTab) {
        state.tab = tab;
      },
      setDay(state, day: string) {
        state.day = day;
      },
    },
  });

/** Store props injected into Social Layer's page and section by `ctx.slots.register`. */
export interface SolaStoreProps {
  readonly useStore: SourceHook<SolaUiState>;
  readonly actions: {
    readonly editBind: (group: string, on: boolean) => void;
    readonly resetBind: () => void;
    readonly setTab: (tab: SolaSectionTab) => void;
    readonly setDay: (day: string) => void;
  };
}
