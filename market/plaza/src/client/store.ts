import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

import type { WorkFilter } from "./controls.tsx";

export interface WallPosition {
  readonly id: string;
  readonly offset: number;
  readonly limit: number;
  readonly newest: number;
}

interface BrowseState {
  filter: WorkFilter;
  position: WallPosition | null;
}

export const initialFilter: WorkFilter = { event: "", kind: "all", sort: "recommended", query: "" };

type StudioSection = "library" | "hero" | "rules";
type CandFilter = "library" | "shown" | "all" | "hidden";

interface PlazaUiState {
  browse: BrowseState;
  topicFilter: string;
  pickSection: StudioSection;
  pickQuery: string;
  pickTab: CandFilter;
  ruleDraft: string;
}

export const plazaStore = () =>
  defineStore({
    init: (): PlazaUiState => ({
      browse: { filter: initialFilter, position: null },
      topicFilter: "all",
      pickSection: "library",
      pickQuery: "",
      pickTab: "library",
      ruleDraft: "",
    }),
    actions: {
      browse(state, next: BrowseState) {
        state.browse = next;
      },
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

export interface PlazaStoreProps {
  readonly useStore: SourceHook<PlazaUiState>;
  readonly actions: {
    readonly browse: (next: BrowseState) => void;
    readonly setTopicFilter: (topicFilter: string) => void;
    readonly setPickSection: (section: StudioSection) => void;
    readonly setPickQuery: (query: string) => void;
    readonly setPickTab: (tab: CandFilter) => void;
    readonly setRuleDraft: (draft: string) => void;
  };
}
