import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

type StudioSection = "library" | "hero" | "rules";
type CandFilter = "library" | "shown" | "all" | "hidden";

interface PlazaUiState {
  topicFilter: string;
  pickSection: StudioSection;
  pickQuery: string;
  pickTab: CandFilter;
  ruleDraft: string;
}

/** Creates a per-registration dsh store for PlazaPage. */
export const plazaStore = () =>
  defineStore({
    init: (): PlazaUiState => ({
      topicFilter: "all",
      pickSection: "library",
      pickQuery: "",
      pickTab: "library",
      ruleDraft: "",
    }),
    actions: {
      setTopicFilter(state, topicFilter: string) {
        state.topicFilter = topicFilter;
      },
      setPickSection(state, section: StudioSection) {
        state.pickSection = section;
      },
      setPickQuery(state, query: string) {
        state.pickQuery = query;
      },
      setPickTab(state, tab: CandFilter) {
        state.pickTab = tab;
      },
      setRuleDraft(state, draft: string) {
        state.ruleDraft = draft;
      },
    },
  });

/** Store props injected into PlazaPage by `ctx.slots.register`. */
export interface PlazaStoreProps {
  readonly useStore: SourceHook<PlazaUiState>;
  readonly actions: {
    readonly setTopicFilter: (topicFilter: string) => void;
    readonly setPickSection: (section: StudioSection) => void;
    readonly setPickQuery: (query: string) => void;
    readonly setPickTab: (tab: CandFilter) => void;
    readonly setRuleDraft: (draft: string) => void;
  };
}
