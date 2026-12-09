import { defineCommands, refused, s } from "@pol/app-kit";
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

interface Args {
  readonly list: { readonly limit?: number; readonly cursor?: string };
  readonly write: { readonly text: string };
  readonly remove: { readonly key: string };
}

interface Ret {
  readonly list: { readonly notes: readonly NoteRow[]; readonly nextCursor?: string };
  readonly write: { readonly written: boolean };
  readonly remove: { readonly removed: boolean; readonly key: string };
}

function paginateNotes(
  all: readonly NoteRow[],
  args: { readonly limit?: number; readonly cursor?: string },
): { readonly notes: readonly NoteRow[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { notes: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => item.key === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const notes = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + notes.length >= all.length) return { notes };
  const last = notes.at(-1)?.key ?? "";
  const nextCursor = last !== "" && all.filter((item) => item.key === last).length === 1 ? last : String(start + notes.length);
  return { notes, nextCursor };
}

export function notesCommands(ops: NotesCommandOps) {
  return defineCommands<Args, Ret>({
    list: {
      doc: "List personal notes stored on this device.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        notes: s.array(noteRowSchema, Number.MAX_SAFE_INTEGER),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        const page = paginateNotes(await ops.list(), args);
        return {
          ok: true as const,
          data: {
            notes: page.notes,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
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
      nextStep: "Verify your identity and try writing the note again.",
      async run({ text }) {
        if (!ops.signedIn()) {
          return refused("forbidden", "Sign in first.", undefined, "Unlock or create an identity on this device before writing notes.");
        }
        const { written } = await ops.write(text);
        return { ok: true as const, data: { written } };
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
      nextStep: "Verify the note key via notes.list and try again.",
      async run({ key }) {
        if (!ops.signedIn()) {
          return refused("forbidden", "Sign in first.", undefined, "Unlock or create an identity on this device before removing notes.");
        }
        const { removed } = await ops.remove(key);
        if (!removed) {
          return refused("not_found", "Note not found.", "key", "Run notes.list to inspect existing note keys before removing.");
        }
        return { ok: true as const, data: { removed: true, key: key.trim() } };
      },
    },
  });
}

export type NotesCommands = ReturnType<typeof notesCommands>;
