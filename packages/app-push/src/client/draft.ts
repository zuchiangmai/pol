// What 出品's page keeps while the person works in it (the registration's
// `store`, dsh's store seat): which screen is open, and the form they are
// filling in, words typed halfway included. It is kept for as long as the
// page's registration stands, so leaving /push and coming back finds the
// form as it was left. Records are not kept here: what the city holds comes
// from the model's source.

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
      /** Opens a screen; the form is left as it is. */
      open(state, screen: Screen) {
        state.screen = screen;
      },
      /** Opens a form on `screen`, filled in with `draft`. */
      start(state, screen: Screen, draft: Draft) {
        state.screen = screen;
        state.draft = draft;
      },
      /** Changes parts of the form; any change clears what went wrong at the last press. */
      write(state, patch: Partial<Omit<Draft, "error">>) {
        state.draft = { ...state.draft, ...patch, error: undefined };
      },
      /** Says why the form's button did not publish. */
      fail(state, error: string) {
        state.draft = { ...state.draft, error };
      },
    },
  });

export type PushStore = ReturnType<typeof pushStore>;
