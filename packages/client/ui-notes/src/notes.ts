// 日志's notes: what is written and what is read back, in one place, so the
// two stay one pair. A note is a NOTE_TYPE record signed by the person to the
// city, at a fresh key; the list is every note of theirs this device holds,
// newest first: kept or on its way (`pending`), and the ones the city would
// not keep, which stay on this device and say so (`unkept`).
//
// The model hands the page one source, the notes (`notes`), and one action,
// writing one (`write`). It reads this device alone: when the page's row
// starts, and again whenever a note of this type changes here (written here,
// delivered, refused, arriving from another device of the person's) or
// another person is on this device (the store tells its watchers then). One
// reading at a time; a change that comes meanwhile is read once more after
// it. Writing needs no way to the city: the note is kept here first and
// listed as waiting until the city has it (zumind 0143).

import { cell, type Source } from "@pol/app-kit/source";
import type { AppProjections } from "@pol/contract/app";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, type Unit } from "@pol/contract/projection";
import type { RecordClient } from "@pol/device";
import { type Header, randomKey, type ValueMap } from "@pol/zu";

/** A demonstration type, until record types are designed: the one type this row signs. */
export const NOTE_TYPE = "pol/note";

export interface Note {
  readonly header: Header;
  readonly body: ValueMap | undefined;
  /** Written here; the city has not kept it yet. */
  readonly pending: boolean;
  /** The city would not keep it. */
  readonly unkept: boolean;
}

type Store = Pick<RecordClient, "query" | "write" | "refused" | "bodyOf">;

/** Signs a note from `text` to the city; false, and nothing signed, when there is nothing but space. Throws as the store does. */
export async function writeNote(store: Pick<Store, "write">, type: string, city: string, text: string): Promise<boolean> {
  const content = text.trim();
  if (content === "") return false;
  await store.write({ type, key: randomKey(), to: city, body: { text: content } });
  return true;
}

/** Every note `did` signed that this device holds, newest first. */
export async function readNotes(store: Pick<Store, "query" | "refused" | "bodyOf">, type: string, did: string): Promise<Note[]> {
  // Every record the store gives out was checked when it arrived: the signature, the key against the directory, the body against its CID.
  const kept = await store.query({ by: did, type });
  // A note the city would not keep is still on this device: it stays in the list, and says so.
  const unkept = await Promise.all(
    store
      .refused()
      .filter(({ entry }) => entry.header.type === type && entry.header.by === did)
      .map(async ({ entry }) => ({ header: entry.header, body: await store.bodyOf(entry), pending: false, unkept: true })),
  );
  return [...kept.map((r) => ({ header: r.header, body: r.body, pending: r.pending === true, unkept: false })), ...unkept].sort(
    (a, b) => Number(b.header.at) - Number(a.header.at),
  );
}

/** One note as the page lists it. */
export interface NoteRow {
  /** The record's key, which names the row. */
  readonly key: string;
  /** What it says; undefined for a note with no text. */
  readonly text: string | undefined;
  /** When it was signed, in milliseconds. */
  readonly at: number;
  readonly pending: boolean;
  readonly unkept: boolean;
}

/** 日志 as the page shows it. */
export interface Notes {
  /** The person whose notes these are; undefined with no identity on this device (or no store), and then there is no page. */
  readonly by: string | undefined;
  /** False until this device's notes have been read for `by`. */
  readonly ready: boolean;
  /** The person's notes, newest first. */
  readonly list: readonly NoteRow[];
}

export interface NotesModel {
  readonly sources: { readonly notes: Source<Notes> };
  /** Signs a note to the city from `text`; false, and nothing signed, when there is nothing but space. Throws as the store does. */
  write(text: string): Promise<boolean>;
}

export interface NotesEnv {
  /** The store, granted this row's type; undefined when the page has none. */
  readonly store: Store | undefined;
  /** Projection registry driving reactive reloads for this row's notes. */
  readonly projections?: Pick<AppProjections, "register">;
  /** Called when the active identity on this device changes. */
  readonly onIdentity?: (listener: () => void) => () => void;
  /** The city the notes are signed to. */
  readonly city: string;
  /** The person on this device; undefined with no identity here. */
  who(): string | undefined;
}

const rowOf = (n: Note): NoteRow => ({
  key: n.header.key,
  text: typeof n.body?.text === "string" ? n.body.text : undefined,
  at: Number(n.header.at),
  pending: n.pending,
  unkept: n.unkept,
});

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `next`, keeping `was`'s list where it reads the same; `was` itself when nothing changed. */
function kept(was: Notes, next: Notes): Notes {
  const list = same(was.list, next.list) ? was.list : next.list;
  return list === was.list && next.by === was.by && next.ready === was.ready ? was : { ...next, list };
}

/** One folded local note kept by `notesUnit`. */
export interface FoldedNote extends NoteRow {
  readonly by: string;
  readonly cid: string;
}

/** Pure order-invariant fold unit for local notes of `type`, newest first. */
export function notesUnit(type = NOTE_TYPE): Unit<Paths<FoldedNote>, readonly FoldedNote[]> {
  return {
    key: "ui-notes.notes",
    reads: [{ type }],
    version: 1,
    localOnly: true,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (record.header.type !== type) return state;
      return latest(state, record, (r) => ({
        by: r.header.by,
        cid: r.cid.toString(),
        key: r.header.key,
        text: typeof r.body?.text === "string" ? r.body.text : undefined,
        at: Number(r.header.at),
        pending: r.pending === true,
        unkept: false,
      }));
    },
    view(state) {
      return entriesOf(state)
        .map((e) => e.value)
        .sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid));
    },
  };
}

/** 日志's model, driven by `notesUnit` until `stop`. */
export function notesModel(env: NotesEnv): NotesModel & { stop(): void } {
  const { store } = env;
  const notes = cell<Notes>({ by: store ? env.who() : undefined, ready: false, list: [] });
  /** The reading on now, and the one more that follows it for whatever changed meanwhile. */
  let reading: Promise<void> | undefined;
  let next: Promise<void> | undefined;

  // Only this row's own type: a note written, delivered or refused here, or one from another device of the person's.
  const unit = store ? env.projections?.register(notesUnit(NOTE_TYPE)) : undefined;

  const read = async (): Promise<Notes> => {
    const by = store ? env.who() : undefined;
    if (!store || by === undefined) return { by: undefined, ready: true, list: [] };
    if (unit) {
      const folded = await unit.settled();
      const mine: NoteRow[] = folded
        .filter((n) => n.by === by)
        .map(({ key, text, at, pending, unkept }) => ({ key, text, at, pending, unkept }));
      const unkept = await Promise.all(
        store
          .refused()
          .filter(({ entry }) => entry.header.type === NOTE_TYPE && entry.header.by === by)
          .map(async ({ entry }) => rowOf({ header: entry.header, body: await store.bodyOf(entry), pending: false, unkept: true })),
      );
      const list = [...mine, ...unkept].sort((a, b) => b.at - a.at);
      return { by, ready: true, list };
    }
    return { by, ready: true, list: (await readNotes(store, NOTE_TYPE, by)).map(rowOf) };
  };
  /** Reads; resolves once a reading that began after the call is in the source. */
  const load = (): Promise<void> => {
    if (reading === undefined) {
      reading = (async () => {
        try {
          notes.set(kept(notes.getSnapshot(), await read()));
        } finally {
          reading = undefined;
        }
      })();
      return reading;
    }
    // One reading at a time: whatever changed meanwhile is read once more after it, for all who asked.
    next ??= reading
      .catch(() => undefined)
      .then(() => {
        next = undefined;
        return load();
      });
    return next;
  };
  const reload = (): void => void load().catch(() => undefined);

  // Another person on this device: the page is theirs from now on, and is not ready until their notes are read.
  const changed = (): void => {
    const was = notes.getSnapshot();
    const by = store ? env.who() : undefined;
    if (by !== was.by) notes.set({ by, ready: false, list: [] });
    reload();
  };
  let ready = false;
  const unsub = unit?.subscribe(() => {
    if (!ready) {
      ready = true;
      return;
    }
    changed();
  });
  const unid = env.onIdentity?.(changed);
  reload();

  return {
    sources: { notes: { getSnapshot: notes.getSnapshot, subscribe: notes.subscribe } },
    async write(text) {
      if (!store || env.who() === undefined) throw new Error("要先登录。");
      const done = await writeNote(store, NOTE_TYPE, env.city, text);
      await load();
      return done;
    },
    stop() {
      unsub?.();
      unit?.dispose();
      unid?.();
    },
  };
}
