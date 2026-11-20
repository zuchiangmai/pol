// What 日志's page keeps while the person writes (the registration's `store`,
// dsh's store seat): the words typed and not sent yet. They are kept for as
// long as the page's registration stands, so leaving /notes and coming back,
// or the page drawn in new words, finds them as they were left. The notes
// themselves are not kept here: they come from the model's source.

import { defineStore } from "@pol/ui/helpers";

export interface NotesUi {
  /** What is typed in the box and not sent yet. */
  draft: string;
}

/** The store's declaration; made once for each registration of the page (a handle is not kept at module level). */
export const notesStore = () =>
  defineStore({
    init: (): NotesUi => ({ draft: "" }),
    actions: {
      /** The box now says `text`. */
      type(state, text: string) {
        state.draft = text;
      },
      /** The note was signed: the box is empty again. */
      sent(state) {
        state.draft = "";
      },
    },
  });
