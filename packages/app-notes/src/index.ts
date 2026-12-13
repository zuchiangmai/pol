import type { RecordClient } from "@pol/device";
import type {} from "@pol/ui-city";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { notesModel } from "./model.ts";

export { type NotesCommandOps, type NotesCommands, notesCommands } from "./commands.ts";
export {
  type FoldedNote,
  NOTE_TYPE,
  type NoteRow,
  type Notes,
  type NotesEnv,
  type NotesModel,
  type NotesStore,
  type NoteWrite,
  notesModel,
  notesUnit,
  readNotes,
  removeNote,
  writeNote,
} from "./model.ts";

export const name = "app-notes";
export const about = {
  title: "Notes",
  summary: "Personal signed notes stored on this device and synced to the city",
  version: pkg.version,
  home: "/notes",
};
export const inject = ["store"];

function resolveActiveCity(ctx: Context): string {
  const cityDid = ctx.get("city")?.now().did;
  if (cityDid) return cityDid;
  return ctx.get("uiCity")?.did ?? "";
}

export function apply(ctx: Context): void {
  const store: RecordClient = ctx.store;
  const model = notesModel({
    store,
    projections: ctx.get("projections"),
    onIdentity: (listener) => {
      const offLoaded = ctx.on("keys/loaded", listener);
      const offUnloaded = ctx.on("keys/unloaded", listener);
      return () => {
        offLoaded();
        offUnloaded();
      };
    },
    city: () => resolveActiveCity(ctx),
    who: () => ctx.get("keys")?.did(),
  });
  ctx.effect(() => () => model.stop(), "app-notes.model");
  ctx.provide("model.notes", model);
}
