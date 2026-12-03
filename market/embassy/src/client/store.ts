import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";

interface EmbassyUiState {
  intakeSource: string;
  peopleQuery: string;
  peopleFilter: string;
  peopleSort: string;
  logKind: string;
  logQuery: string;
  logLimit: number;
  capabilityCategory: string;
  providerCategory: string;
  providerQuery: string;
}

/** Creates a per-registration dsh store for EmbassyPage. */
export const embassyStore = () =>
  defineStore({
    init: (): EmbassyUiState => ({
      intakeSource: "",
      peopleQuery: "",
      peopleFilter: "all",
      peopleSort: "new",
      logKind: "",
      logQuery: "",
      logLimit: 200,
      capabilityCategory: "",
      providerCategory: "",
      providerQuery: "",
    }),
    actions: {
      setIntakeSource(state, source: string) {
        state.intakeSource = source;
      },
      setPeopleQuery(state, query: string) {
        state.peopleQuery = query;
      },
      setPeopleFilter(state, filter: string) {
        state.peopleFilter = filter;
      },
      setPeopleSort(state, sort: string) {
        state.peopleSort = sort;
      },
      setLogKind(state, kind: string) {
        state.logKind = kind;
      },
      setLogQuery(state, query: string) {
        state.logQuery = query;
      },
      moreLog(state) {
        state.logLimit += 200;
      },
      setCapabilityCategory(state, category: string) {
        state.capabilityCategory = category;
      },
      setProviderCategory(state, category: string) {
        state.providerCategory = category;
      },
      setProviderQuery(state, query: string) {
        state.providerQuery = query;
      },
    },
  });

/** Store props injected into EmbassyPage by `ctx.slots.register`. */
export interface EmbassyStoreProps {
  readonly useStore: SourceHook<EmbassyUiState>;
  readonly actions: {
    readonly setIntakeSource: (source: string) => void;
    readonly setPeopleQuery: (query: string) => void;
    readonly setPeopleFilter: (filter: string) => void;
    readonly setPeopleSort: (sort: string) => void;
    readonly setLogKind: (kind: string) => void;
    readonly setLogQuery: (query: string) => void;
    readonly moreLog: () => void;
    readonly setCapabilityCategory: (category: string) => void;
    readonly setProviderCategory: (category: string) => void;
    readonly setProviderQuery: (query: string) => void;
  };
}
