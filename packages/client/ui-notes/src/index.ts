import type { NotesModel } from "@pol/app-notes";
import { MISSING_PAGE } from "@pol/contract/routes";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { notesStore } from "./draft.ts";
import type { MissingFace, NotesFace, Say, Words } from "./face.ts";
import { appWait } from "./missing.ts";
import { MissingPage } from "./missing-page.tsx";
import { NotesPage } from "./notes-page.tsx";

export const name = "ui-notes";
export const inject = ["slots", "layout", "locale"];

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const words: Words = { os: ctx.locale.bind("os") as Say, log: ctx.locale.bind("log") as Say };
  const back = (): void => layout.back();

  layout.page({ key: "shell.notes", exact: ["/notes"], title: () => words.log("Log") });
  ctx.inject(["model.notes"], (c) => {
    const model: NotesModel = c["model.notes"];
    const actions = withSaid({ write: (text: string) => model.write(text) }, "pol-shell");
    const face = (): NotesFace => ({ hooks: model.sources, write: actions.write, back, words });
    const store = notesStore();
    c.slots.inject("main", () =>
      c.slots.register({ name: "main", key: "shell.notes", locale: "pol-shell", store, inject: face }, NotesPage),
    );
  });

  const wait = appWait({
    at: layout.panelInfo,
    apps: () => ctx.get("apps")?.list() ?? [],
    onApps: (listener) => ctx.on("apps/changed", listener),
  });
  ctx.effect(() => wait.stop, "ui-notes.wait");
  const missing = (): MissingFace => ({ hooks: { appWait: wait.source }, back, words });
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: MISSING_PAGE, locale: "pol-shell", inject: missing }, MissingPage),
  );
}
