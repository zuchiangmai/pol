import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { EchoMentionRole, EchoRecapCredits, EchoWatchKind } from "../model.ts";

export type EchoRailFilter = "all" | EchoWatchKind;
export type EchoLedgerRoleFilter = "all" | "ext" | EchoMentionRole;
export type EchoLedgerSort = "eng" | "time";
export type EchoMetricTab = "views" | "saves" | "feedback" | "posts";
export type EchoRangeKey = "7d" | "30d" | "all";
export type EchoPostSlice = "all" | "criticism" | "saved";
export type EchoPostDensity = "posts" | "topics";
export type EchoTableSort = "date" | "views" | "saves" | "criticism";

interface EchoUiState {
  scopeId: string;
  metricTab: EchoMetricTab;
  rangeKey: EchoRangeKey;
  dayFilter: string;
  postSlice: EchoPostSlice;
  postDensity: EchoPostDensity;
  tableSort: EchoTableSort;
  page: number;
  openTopics: Record<string, boolean>;
  accountBack: "overview" | "accounts";
  railFilter: EchoRailFilter;
  railQuery: string;
  selectedWatchId: string;
  catFilter: string;
  roleFilter: EchoLedgerRoleFilter;
  pfFilter: string;
  stepFilter: string;
  vpFilter: string;
  workFilter: string;
  postQuery: string;
  postSort: EchoLedgerSort;
  linkRoleDraft: EchoMentionRole;
  noteDrafts: Record<string, string>;
  noteCredits: Record<string, EchoRecapCredits>;
  linkDrafts: Record<string, string>;
}

export const echoStore = () =>
  defineStore({
    init: (): EchoUiState => ({
      scopeId: "all",
      metricTab: "views",
      rangeKey: "30d",
      dayFilter: "",
      postSlice: "all",
      postDensity: "posts",
      tableSort: "date",
      page: 1,
      openTopics: {},
      accountBack: "overview",
      railFilter: "all",
      railQuery: "",
      selectedWatchId: "",
      catFilter: "",
      roleFilter: "all",
      pfFilter: "all",
      stepFilter: "",
      vpFilter: "",
      workFilter: "",
      postQuery: "",
      postSort: "eng",
      linkRoleDraft: "person",
      noteDrafts: {},
      noteCredits: {},
      linkDrafts: {},
    }),
    actions: {
      setScopeId(state, scopeId: string) {
        state.scopeId = scopeId;
        state.dayFilter = "";
        state.pfFilter = "all";
        state.page = 1;
      },
      setMetricTab(state, metricTab: EchoMetricTab) {
        state.metricTab = metricTab;
      },
      setRangeKey(state, rangeKey: EchoRangeKey) {
        state.rangeKey = rangeKey;
        state.dayFilter = "";
        state.page = 1;
      },
      setDayFilter(state, dayFilter: string) {
        state.dayFilter = state.dayFilter === dayFilter ? "" : dayFilter;
        state.page = 1;
      },
      setPostSlice(state, postSlice: EchoPostSlice) {
        state.postSlice = postSlice;
        if (postSlice === "criticism") state.tableSort = "criticism";
        else if (postSlice === "saved") state.tableSort = "saves";
        else state.tableSort = "date";
        state.page = 1;
      },
      setPostDensity(state, postDensity: EchoPostDensity) {
        state.postDensity = postDensity;
        state.page = 1;
      },
      setTableSort(state, tableSort: EchoTableSort) {
        state.tableSort = tableSort;
        state.page = 1;
      },
      setPage(state, page: number) {
        state.page = page;
      },
      toggleTopic(state, topicKey: string) {
        state.openTopics[topicKey] = !state.openTopics[topicKey];
      },
      setAccountBack(state, from: "overview" | "accounts") {
        state.accountBack = from;
      },
      setRailFilter(state, railFilter: EchoRailFilter) {
        state.railFilter = railFilter;
      },
      setRailQuery(state, railQuery: string) {
        state.railQuery = railQuery;
      },
      selectWatch(state, watchId: string) {
        state.selectedWatchId = watchId;
        state.roleFilter = "all";
        state.pfFilter = "all";
        state.stepFilter = "";
        state.vpFilter = "";
        state.workFilter = "";
        state.postQuery = "";
      },
      setCatFilter(state, catFilter: string) {
        state.catFilter = catFilter;
      },
      setRoleFilter(state, roleFilter: EchoLedgerRoleFilter) {
        state.roleFilter = roleFilter;
      },
      setPfFilter(state, pfFilter: string) {
        state.pfFilter = pfFilter;
      },
      setStepFilter(state, stepFilter: string) {
        state.stepFilter = stepFilter;
      },
      setVpFilter(state, vpFilter: string) {
        state.vpFilter = vpFilter;
      },
      setWorkFilter(state, workFilter: string) {
        state.workFilter = workFilter;
      },
      setPostQuery(state, postQuery: string) {
        state.postQuery = postQuery;
      },
      setPostSort(state, postSort: EchoLedgerSort) {
        state.postSort = postSort;
      },
      setLinkRoleDraft(state, role: EchoMentionRole) {
        state.linkRoleDraft = role;
      },
      clearLedgerFilters(state) {
        state.roleFilter = "all";
        state.pfFilter = "all";
        state.stepFilter = "";
        state.vpFilter = "";
        state.workFilter = "";
        state.postQuery = "";
      },
      setNoteCredits(state, targetId: string, credits: EchoRecapCredits) {
        state.noteCredits[targetId] = credits;
      },
      setNoteDraft(state, targetId: string, text: string) {
        state.noteDrafts[targetId] = text;
      },
      setLinkDraft(state, targetId: string, url: string) {
        if (url === "") delete state.linkDrafts[targetId];
        else state.linkDrafts[targetId] = url;
      },
    },
  });

export interface EchoStoreProps {
  readonly useStore: SourceHook<EchoUiState>;
  readonly actions: {
    readonly setScopeId: (scopeId: string) => void;
    readonly setMetricTab: (metricTab: EchoMetricTab) => void;
    readonly setRangeKey: (rangeKey: EchoRangeKey) => void;
    readonly setDayFilter: (dayFilter: string) => void;
    readonly setPostSlice: (postSlice: EchoPostSlice) => void;
    readonly setPostDensity: (postDensity: EchoPostDensity) => void;
    readonly setTableSort: (tableSort: EchoTableSort) => void;
    readonly setPage: (page: number) => void;
    readonly toggleTopic: (topicKey: string) => void;
    readonly setAccountBack: (from: "overview" | "accounts") => void;
    readonly setRailFilter: (railFilter: EchoRailFilter) => void;
    readonly setRailQuery: (railQuery: string) => void;
    readonly selectWatch: (watchId: string) => void;
    readonly setCatFilter: (catFilter: string) => void;
    readonly setRoleFilter: (roleFilter: EchoLedgerRoleFilter) => void;
    readonly setPfFilter: (pfFilter: string) => void;
    readonly setStepFilter: (stepFilter: string) => void;
    readonly setVpFilter: (vpFilter: string) => void;
    readonly setWorkFilter: (workFilter: string) => void;
    readonly setPostQuery: (postQuery: string) => void;
    readonly setPostSort: (postSort: EchoLedgerSort) => void;
    readonly setLinkRoleDraft: (role: EchoMentionRole) => void;
    readonly clearLedgerFilters: () => void;
    readonly setNoteDraft: (targetId: string, text: string) => void;
    readonly setNoteCredits: (targetId: string, credits: EchoRecapCredits) => void;
    readonly setLinkDraft: (targetId: string, url: string) => void;
  };
}
