import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

/** Space category filter on the schedule grid. */
export type KindFilter = "all" | "public" | "room";

interface SpacesUiState {
  dayOffset: number;
  filter: KindFilter;
}

/** Creates a per-registration dsh store for SpacesPage. */
export const spacesStore = () =>
  defineStore({
    init: (): SpacesUiState => ({
      dayOffset: 0,
      filter: "all",
    }),
    actions: {
      shiftDay(state, delta: number) {
        state.dayOffset += delta;
      },
      resetDay(state) {
        state.dayOffset = 0;
      },
      setFilter(state, filter: KindFilter) {
        state.filter = filter;
      },
    },
  });

/** Store props injected into SpacesPage by `ctx.slots.register`. */
export interface SpacesStoreProps {
  readonly useStore: SourceHook<SpacesUiState>;
  readonly actions: {
    readonly shiftDay: (delta: number) => void;
    readonly resetDay: () => void;
    readonly setFilter: (filter: KindFilter) => void;
  };
}
