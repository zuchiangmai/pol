import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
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
  unsaid: Record<string, string>;
  layout: Layout | "";
  sort: Sort;
  finds: Record<string, string>;
}

/** Creates a per-registration dsh store for ArchivePage. */
export const archiveStore = () =>
  defineStore({
    init: (): ArchiveUiState => ({
      look: { view: "chans", kind: "all" },
      query: "",
      chanViews: {},
      unsaid: {},
      layout: "",
      sort: "new",
      finds: {},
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
      setUnsaid(state, blockId: string, text: string) {
        if (text.trim() === "") delete state.unsaid[blockId];
        else state.unsaid[blockId] = text;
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
    },
  });

/** Store props injected into ArchivePage by `ctx.slots.register`. */
export interface ArchiveStoreProps {
  readonly useStore: SourceHook<ArchiveUiState>;
  readonly actions: {
    readonly setLook: (look: SpaceLook) => void;
    readonly setQuery: (query: string) => void;
    readonly setChanView: (chanId: string, view: WallView) => void;
    readonly setUnsaid: (blockId: string, text: string) => void;
    readonly setLayout: (layout: Layout) => void;
    readonly setSort: (sort: Sort) => void;
    readonly setFind: (shelf: string, text: string) => void;
  };
}
