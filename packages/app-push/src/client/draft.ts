import { defineStore } from "@pol/ui/helpers";
import type { Code } from "../model.ts";

export type Screen =
  | { readonly kind: "list" }
  | { readonly kind: "new" }
  | { readonly kind: "app"; readonly id: string }
  | { readonly kind: "edit"; readonly id: string };

export interface Draft {
  readonly code: Code | undefined;
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly version: string;
  readonly color: string;
  readonly icon: string;
  readonly notes: string;
  readonly error: string | undefined;
}

export interface PushUi {
  screen: Screen;
  draft: Draft;
}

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
