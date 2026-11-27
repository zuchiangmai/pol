import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface ZutalkUiState {
  picked: string;
  customDid: string;
  dollars: string;
  days: number;
}

/** Creates a per-registration dsh store for ZutalkPage. */
export const zutalkStore = () =>
  defineStore({
    init: (): ZutalkUiState => ({ picked: "", customDid: "", dollars: "10", days: 90 }),
    actions: {
      setPicked(state, picked: string) {
        state.picked = picked;
      },
      setCustomDid(state, customDid: string) {
        state.customDid = customDid;
      },
      setDollars(state, dollars: string) {
        state.dollars = dollars;
      },
      setDays(state, days: number) {
        state.days = days;
      },
    },
  });

/** Store props injected into ZutalkPage by `ctx.slots.register`. */
export interface ZutalkStoreProps {
  readonly useStore: SourceHook<ZutalkUiState>;
  readonly actions: {
    readonly setPicked: (picked: string) => void;
    readonly setCustomDid: (customDid: string) => void;
    readonly setDollars: (dollars: string) => void;
    readonly setDays: (days: number) => void;
  };
}
