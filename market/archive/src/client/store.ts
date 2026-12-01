import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { EvSort, EvWhen } from "./lib/evlist.ts";
import type { Layout, Sort } from "./lib/items.ts";
import type { WallView } from "./lib/wall.ts";

/** What a space page shows: its topics/events (`chans`) or its materials (`blocks`), the active kind filter, and whether only materials of no event (`loose`). */
export interface SpaceLook {
  readonly view: "chans" | "blocks";
  readonly kind: WallView;
  readonly loose?: boolean;
}

interface ArchiveUiState {
  look: SpaceLook;
  query: string;
  chanViews: Record<string, WallView>;
  layout: Layout | "";
  sort: Sort;
  finds: Record<string, string>;
  evWhen: EvWhen;
  evSort: EvSort;
  evPage: number;
}

/** Creates a per-registration dsh store for ArchivePage. */
export const archiveStore = () =>
  defineStore({
    init: (): ArchiveUiState => ({
      look: { view: "chans", kind: "all" },
      query: "",
      chanViews: {},
      layout: "",
      sort: "new",
      finds: {},
      evWhen: "all",
      evSort: "start",
      evPage: 0,
    }),
    actions: {
      setLook(state, look: SpaceLook) {
        state.look = look;
      },
      setQuery(state, query: string) {
        state.query = query;
      },
      setChanView(state, chanId: string, view: WallView) {
        state.chanViews[chanId] = view;
      },
      setLayout(state, layout: Layout) {
        state.layout = layout;
      },
      setSort(state, sort: Sort) {
        state.sort = sort;
      },
      setFind(state, shelf: string, text: string) {
        if (text === "") delete state.finds[shelf];
        else state.finds[shelf] = text;
      },
      setEvWhen(state, when: EvWhen) {
        state.evWhen = when;
        state.evPage = 0;
      },
      setEvSort(state, sort: EvSort) {
        state.evSort = sort;
        state.evPage = 0;
      },
      setEvPage(state, page: number) {
        state.evPage = page;
      },
    },
  });

/** Store props injected into ArchivePage by `ctx.slots.register`. */
export interface ArchiveStoreProps {
  readonly useStore: SourceHook<ArchiveUiState>;
  readonly actions: {
    readonly setLook: (look: SpaceLook) => void;
    readonly setQuery: (query: string) => void;
    readonly setChanView: (chanId: string, view: WallView) => void;
    readonly setLayout: (layout: Layout) => void;
    readonly setSort: (sort: Sort) => void;
    readonly setFind: (shelf: string, text: string) => void;
    readonly setEvWhen: (when: EvWhen) => void;
    readonly setEvSort: (sort: EvSort) => void;
    readonly setEvPage: (page: number) => void;
  };
}
