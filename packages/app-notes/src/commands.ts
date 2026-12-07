import { type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
import type { NoteRow } from "./model.ts";

export interface NotesCommandOps {
  list(): Promise<readonly NoteRow[]>;
  write(text: string): Promise<{ readonly written: boolean }>;
  remove(key: string): Promise<{ readonly removed: boolean }>;
  signedIn(): boolean;
}

const noteRowSchema = s.object({
  key: s.doc(s.string(), "Record key of the note"),
  text: s.optional(s.doc(s.string(), "Note body text")),
  at: s.doc(s.int(), "Timestamp in milliseconds when the note was signed"),
  pending: s.doc(s.boolean(), "True while waiting to sync to the city"),
  unkept: s.doc(s.boolean(), "True if rejected by the city"),
});

interface NotesCommandArgs {
  readonly list: Readonly<Record<string, never>>;
  readonly write: { readonly text: string };
  readonly remove: { readonly key: string };
}

interface NotesCommandRet {
  readonly list: { readonly notes: readonly NoteRow[] };
  readonly write: { readonly written: boolean };
  readonly remove: { readonly removed: boolean; readonly key: string };
}

export function notesCommands(ops: NotesCommandOps) {
  return defineCommands<NotesCommandArgs, NotesCommandRet>({
    list: {
      doc: "List personal notes stored on this device.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ notes: s.array(noteRowSchema) }),
      async run(): Promise<ActionOutcome<{ readonly notes: readonly NoteRow[] }>> {
        const notes = await ops.list();
        return { ok: true, data: { notes } };
      },
    },
    write: {
      doc: "Write and sign a new personal note on this device.",
      effect: "write",
      args: s.object({
        text: s.doc(s.string(20_000), "Note content to save"),
      }),
      ret: s.object({ written: s.boolean() }),
      errs: {
        forbidden: "No identity is unlocked on this device.",
      },
      async run({ text }): Promise<ActionOutcome<{ readonly written: boolean }>> {
        if (!ops.signedIn()) {
          return {
            ok: false,
            error: {
              code: "forbidden",
              retryable: false,
              messageKey: "Sign in first.",
              nextStep: "Unlock or create an identity on this device before writing notes.",
            },
          };
        }
        try {
          const { written } = await ops.write(text);
          return { ok: true, data: { written } };
        } catch (err) {
          const base = actionErrorOf(err);
          return {
            ok: false,
            error: {
              ...base,
              nextStep: base.nextStep ?? "Verify your identity and try writing the note again.",
            },
          };
        }
      },
    },
    remove: {
      doc: "Remove a personal note by record key.",
      effect: "write",
      args: s.object({
        key: s.doc(s.text(256), "Record key of the note to remove"),
      }),
      ret: s.object({ removed: s.boolean(), key: s.string() }),
      errs: {
        forbidden: "No identity is unlocked on this device.",
        not_found: "No note with the given key exists on this device.",
      },
      async run({ key }): Promise<ActionOutcome<{ readonly removed: boolean; readonly key: string }>> {
        if (!ops.signedIn()) {
          return {
            ok: false,
            error: {
              code: "forbidden",
              retryable: false,
              messageKey: "Sign in first.",
              nextStep: "Unlock or create an identity on this device before removing notes.",
            },
          };
        }
        try {
          const { removed } = await ops.remove(key);
          if (!removed) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "key",
                retryable: false,
                messageKey: "Note not found.",
                nextStep: "Run notes.list to inspect existing note keys before removing.",
              },
            };
          }
          return { ok: true, data: { removed: true, key: key.trim() } };
        } catch (err) {
          const base = actionErrorOf(err);
          return {
            ok: false,
            error: {
              ...base,
              nextStep: base.nextStep ?? "Verify the note key via notes.list and try again.",
            },
          };
        }
      },
    },
  });
}

export type NotesCommands = ReturnType<typeof notesCommands>;
