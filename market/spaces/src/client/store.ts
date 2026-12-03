import type { SpaceCategory } from "@pol/app-kit";
import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

/** Category filter on the space gallery view. */
export type CategoryFilter = "all" | SpaceCategory;

interface SpacesUiState {
  dayOffset: number;
  filter: CategoryFilter;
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
      setFilter(state, filter: CategoryFilter) {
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
    readonly setFilter: (filter: CategoryFilter) => void;
  };
}
