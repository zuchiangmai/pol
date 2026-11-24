// The row ui-notes, an interface plugin as DeepSeek Harness writes one (its
// ui-slots README): 日志, the notes the person signs (/notes), and the page
// for an address that leads nowhere yet (zumind 0160 plan: ui-notes). It
// registers both pages in `main`: 日志 under its key, with its address and a
// store for the words typed and not sent; and the entry the layout draws
// when no page answers an address (MISSING_PAGE). When the row unloads, the
// registrations, the address, the model's watch and the wait go with it.
//
// What is not a component is here, beside the registrations: the notes'
// model (notes.ts) on the store this row is granted, which holds one type of
// record, the notes' (NOTE_TYPE), and nothing else (packages/bundle-page);
// the wait at an old app's address, with its timer (missing.ts); the
// layout's way back; and the words of V0.2's domains the pages say.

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
// ui-identity: the person's keys are on the device once its row is up, so 日志 knows whose page it is from the start.
export const inject = ["slots", "layout", "locale", "uiCity", "uiIdentity"];

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const words: Words = { os: ctx.locale.bind("os") as Say, log: ctx.locale.bind("log") as Say };
  const back = (): void => layout.back();

  // 日志, once the store is here: the notes are read from it and written to it.
  layout.page({ key: "shell.notes", exact: ["/notes"], title: () => words.log("日志") });
  ctx.inject(["store", "projections"], (c) => {
    const model = notesModel({
      store: c.store,
      projections: c.projections,
      onIdentity: (listener) => c.on("keys/loaded", listener),
      city: c.uiCity.did,
      who: () => c.get("keys")?.did(),
    });
    c.effect(() => model.stop, "ui-notes.watch");
    // What the store throws may be in source words (records.ts, pol-said); it reaches the page in the person's.
    const actions = withSaid({ write: model.write }, "pol-shell");
    const face = (): NotesFace => ({ hooks: model.sources, write: actions.write, back, words });
    const store = notesStore();
    c.slots.inject("main", () =>
      c.slots.register({ name: "main", key: "shell.notes", locale: "pol-shell", store, inject: face }, NotesPage),
    );
  });

  // The layout has the address as pol's already: an old #/ address, a V0.2 address, an app's ID where it is at its
  // short name. One that leads nowhere yet gets a page that says so.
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
