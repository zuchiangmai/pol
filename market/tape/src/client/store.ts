import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface TapeUiState {
  pickedEvent: string;
  pickedFrom: string;
}

/** Creates a per-registration dsh store for TapePage. */
export const tapeStore = () =>
  defineStore({
    init: (): TapeUiState => ({
      pickedEvent: "",
      pickedFrom: "",
    }),
    actions: {
      pickEvent(state, id: string, from: string) {
        state.pickedEvent = id;
        state.pickedFrom = from;
      },
    },
  });

/** Store props injected into TapePage by `ctx.slots.register`. */
export interface TapeStoreProps {
  readonly useStore: SourceHook<TapeUiState>;
  readonly actions: {
    readonly pickEvent: (id: string, from: string) => void;
  };
}
