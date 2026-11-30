import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { EchoMentionRole, EchoWatchKind } from "../model.ts";

export type EchoRailFilter = "all" | EchoWatchKind;
export type EchoLedgerRoleFilter = "all" | "ext" | EchoMentionRole;
export type EchoLedgerSort = "eng" | "time";

interface EchoUiState {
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
  linkDrafts: Record<string, string>;
}

/** Creates a per-registration dsh store for EchoPage. */
export const echoStore = () =>
  defineStore({
    init: (): EchoUiState => ({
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
      linkDrafts: {},
    }),
    actions: {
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
      setNoteDraft(state, targetId: string, text: string) {
        state.noteDrafts[targetId] = text;
      },
      setLinkDraft(state, targetId: string, url: string) {
        if (url === "") delete state.linkDrafts[targetId];
        else state.linkDrafts[targetId] = url;
      },
    },
  });

/** Store props injected into EchoPage by `ctx.slots.register`. */
export interface EchoStoreProps {
  readonly useStore: SourceHook<EchoUiState>;
  readonly actions: {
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
    readonly setLinkDraft: (targetId: string, url: string) => void;
  };
}
