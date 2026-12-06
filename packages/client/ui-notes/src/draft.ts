import { defineStore } from "@pol/ui/helpers";

interface NotesUi {
  draft: string;
}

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
