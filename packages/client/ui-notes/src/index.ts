import { MISSING_PAGE } from "@pol/contract/routes";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-city";
import type { Context } from "cordis";
import { notesStore } from "./draft.ts";
import type { MissingFace, NotesFace, Say, Words } from "./face.ts";
import { appWait } from "./missing.ts";
import { MissingPage } from "./missing-page.tsx";
import { notesModel } from "./notes.ts";
import { NotesPage } from "./notes-page.tsx";

export { NOTE_TYPE } from "./notes.ts";

export const name = "ui-notes";
export const inject = ["slots", "layout", "locale", "uiCity", "uiIdentity"];

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const words: Words = { os: ctx.locale.bind("os") as Say, log: ctx.locale.bind("log") as Say };
  const back = (): void => layout.back();

  layout.page({ key: "shell.notes", exact: ["/notes"], title: () => words.log("Log") });
  ctx.inject(["store", "projections"], (c) => {
    const model = notesModel({
      store: c.store,
      projections: c.projections,
      onIdentity: (listener) => c.on("keys/loaded", listener),
      city: c.uiCity.did,
      who: () => c.get("keys")?.did(),
    });
    c.effect(() => model.stop, "ui-notes.watch");
    const actions = withSaid({ write: model.write }, "pol-shell");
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
