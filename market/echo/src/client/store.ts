import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { EchoMentionRole } from "../model.ts";

type EchoResidentTab = "auto" | "mine" | "city";
type EchoRoleFilter = "all" | EchoMentionRole;

interface EchoUiState {
  catFilter: string;
  residentTab: EchoResidentTab;
  roleFilter: EchoRoleFilter;
  noteDrafts: Record<string, string>;
  linkDrafts: Record<string, string>;
}

/** Creates a per-registration dsh store for EchoPage. */
export const echoStore = () =>
  defineStore({
    init: (): EchoUiState => ({
      catFilter: "",
      residentTab: "auto",
      roleFilter: "all",
      noteDrafts: {},
      linkDrafts: {},
    }),
    actions: {
      setCatFilter(state, catFilter: string) {
        state.catFilter = catFilter;
      },
      setResidentTab(state, tab: EchoResidentTab) {
        state.residentTab = tab;
      },
      setRoleFilter(state, roleFilter: EchoRoleFilter) {
        state.roleFilter = roleFilter;
      },
      setNoteDraft(state, eventId: string, text: string) {
        state.noteDrafts[eventId] = text;
      },
      setLinkDraft(state, eventId: string, url: string) {
        if (url === "") delete state.linkDrafts[eventId];
        else state.linkDrafts[eventId] = url;
      },
    },
  });

/** Store props injected into EchoPage by `ctx.slots.register`. */
export interface EchoStoreProps {
  readonly useStore: SourceHook<EchoUiState>;
  readonly actions: {
    readonly setCatFilter: (catFilter: string) => void;
    readonly setResidentTab: (tab: EchoResidentTab) => void;
    readonly setRoleFilter: (roleFilter: EchoRoleFilter) => void;
    readonly setNoteDraft: (eventId: string, text: string) => void;
    readonly setLinkDraft: (eventId: string, url: string) => void;
  };
}
