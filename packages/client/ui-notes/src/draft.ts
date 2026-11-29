import { defineStore } from "@pol/ui/helpers";

interface NotesUi {
  draft: string;
}

/** The store's declaration; made once for each registration of the page (a handle is not kept at module level). */
export const notesStore = () =>
  defineStore({
    init: (): NotesUi => ({ draft: "" }),
    actions: {
      type(state, text: string) {
        state.draft = text;
      },
      sent(state) {
        state.draft = "";
      },
    },
  });
