import { defineStore } from "@pol/ui/helpers";
import type { Code } from "../model.ts";

/** Which of 出品's screens is open. */
export type Screen =
  | { readonly kind: "list" }
  | { readonly kind: "new" }
  | { readonly kind: "app"; readonly id: string }
  | { readonly kind: "edit"; readonly id: string };

/** The form, as the person fills it in: a new app's, or a change to a published one's. */
export interface Draft {
  /** The app file picked; undefined: none yet (a new app), or the current version's code is kept (a change). */
  readonly code: Code | undefined;
  /** A new app's short name, its address. */
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly version: string;
  readonly color: string;
  readonly icon: string;
  /** What a new version changes. */
  readonly notes: string;
  /** Why the last press of the form's button did not publish; undefined when it did, or before. */
  readonly error: string | undefined;
}

/** The store's state; its actions write it in place (on an immer draft). */
export interface PushUi {
  screen: Screen;
  draft: Draft;
}

/** A new app's form before anything is written in it. */
export const BLANK: Draft = {
  code: undefined,
  name: "",
  title: "",
  summary: "",
  category: "工具",
  version: "0.1.0",
  color: "blue",
  icon: "a-sheet",
  notes: "",
  error: undefined,
};

/** The store's declaration; made once for each registration of the page (a handle is not kept at module level). */
export const pushStore = () =>
  defineStore({
    init: (): PushUi => ({ screen: { kind: "list" }, draft: BLANK }),
    actions: {
      open(state, screen: Screen) {
        state.screen = screen;
      },
      start(state, screen: Screen, draft: Draft) {
        state.screen = screen;
        state.draft = draft;
      },
      write(state, patch: Partial<Omit<Draft, "error">>) {
        state.draft = { ...state.draft, ...patch, error: undefined };
      },
      fail(state, error: string) {
        state.draft = { ...state.draft, error };
      },
    },
  });

export type PushStore = ReturnType<typeof pushStore>;
