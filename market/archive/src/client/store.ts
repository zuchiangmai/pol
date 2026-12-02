import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { WallView } from "./lib/wall.ts";

/** What a space page shows: its topics/events (`chans`) or its materials (`blocks`), and the active kind filter. */
export interface SpaceLook {
  readonly view: "chans" | "blocks";
  readonly kind: WallView;
}

interface ArchiveUiState {
  look: SpaceLook;
  query: string;
  chanViews: Record<string, WallView>;
  unsaid: Record<string, string>;
}

/** Creates a per-registration dsh store for ArchivePage. */
export const archiveStore = () =>
  defineStore({
    init: (): ArchiveUiState => ({
      look: { view: "chans", kind: "all" },
      query: "",
      chanViews: {},
      unsaid: {},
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
  };
}
