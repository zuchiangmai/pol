import { cell, type Source } from "@pol/app-kit/source";
import type { AppProjections } from "@pol/contract/app";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, type Unit } from "@pol/contract/projection";
import type { RecordClient } from "@pol/device";
import { type Header, randomKey, type ValueMap } from "@pol/zu";

export const NOTE_TYPE = "pol/note";

interface Note {
  readonly header: Header;
  readonly body: ValueMap | undefined;
  readonly pending: boolean;
  readonly unkept: boolean;
}

type Store = Pick<RecordClient, "query" | "write" | "refused" | "bodyOf">;

export async function writeNote(store: Pick<Store, "write">, type: string, city: string, text: string): Promise<boolean> {
  const content = text.trim();
  if (content === "") return false;
  await store.write({ type, key: randomKey(), to: city, body: { text: content } });
  return true;
}

export async function readNotes(store: Pick<Store, "query" | "refused" | "bodyOf">, type: string, did: string): Promise<Note[]> {
  const kept = await store.query({ by: did, type });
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

export interface NoteRow {
  readonly key: string;
  readonly text: string | undefined;
  readonly at: number;
  readonly pending: boolean;
  readonly unkept: boolean;
}

export interface Notes {
  readonly by: string | undefined;
  readonly ready: boolean;
  readonly list: readonly NoteRow[];
}

export interface NotesModel {
  readonly sources: { readonly notes: Source<Notes> };
  write(text: string): Promise<boolean>;
}

interface NotesEnv {
  readonly store: Store | undefined;
  readonly projections?: Pick<AppProjections, "register">;
  readonly onIdentity?: (listener: () => void) => () => void;
  readonly city: string;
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

function kept(was: Notes, next: Notes): Notes {
  const list = same(was.list, next.list) ? was.list : next.list;
  return list === was.list && next.by === was.by && next.ready === was.ready ? was : { ...next, list };
}

interface FoldedNote extends NoteRow {
  readonly by: string;
  readonly cid: string;
}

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

export function notesModel(env: NotesEnv): NotesModel & { stop(): void } {
  const { store } = env;
  const notes = cell<Notes>({ by: store ? env.who() : undefined, ready: false, list: [] });
  let reading: Promise<void> | undefined;
  let next: Promise<void> | undefined;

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
    next ??= reading
      .catch(() => undefined)
      .then(() => {
        next = undefined;
        return load();
      });
    return next;
  };
  const reload = (): void => void load().catch(() => undefined);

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
      if (!store || env.who() === undefined) throw new Error("Sign in first.");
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
