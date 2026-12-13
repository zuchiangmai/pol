import { cell, type Source } from "@pol/app-kit/source";
import type { AppProjections } from "@pol/contract/app";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, type ProjectionSource, type Unit } from "@pol/contract/projection";
import type { RecordClient } from "@pol/device";
import { type Header, randomKey, type ValueMap } from "@pol/zu";
import { type NotesCommands, notesCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.notes": NotesModel;
  }
}

export const NOTE_TYPE = "pol/note";

interface Note {
  readonly header: Header;
  readonly body: ValueMap | undefined;
  readonly pending: boolean;
  readonly unkept: boolean;
}

export type NotesStore = Pick<RecordClient, "query" | "write" | "remove" | "refused" | "bodyOf"> & {
  readonly localQuery?: RecordClient["localQuery"];
  readonly want?: RecordClient["want"];
};

export type NoteWrite = { readonly written: true; readonly key: string } | { readonly written: false; readonly key?: never };

async function saveNote(store: Pick<NotesStore, "write">, type: string, city: string, text: string): Promise<NoteWrite> {
  const content = text.trim();
  if (content === "") return { written: false };
  const { key } = await store.write({ type, key: randomKey(), to: city, body: { text: content } });
  return { written: true, key };
}

export async function writeNote(store: Pick<NotesStore, "write">, type: string, city: string, text: string): Promise<boolean> {
  return (await saveNote(store, type, city, text)).written;
}

export async function removeNote(
  store: Pick<NotesStore, "query" | "remove"> & { readonly localQuery?: RecordClient["localQuery"] },
  type: string,
  city: string,
  did: string,
  key: string,
): Promise<boolean> {
  const cleanKey = key.trim();
  if (cleanKey === "") return false;
  const queryFn = typeof store.localQuery === "function" ? store.localQuery.bind(store) : store.query.bind(store);
  const existing = await queryFn({ by: did, type, key: cleanKey });
  if (!existing.some((r) => r.header.by === did && r.header.key === cleanKey && r.body !== undefined)) {
    return false;
  }
  await store.remove({ type, key: cleanKey, to: city });
  return true;
}

export async function readNotes(store: Pick<NotesStore, "query" | "refused" | "bodyOf">, type: string, did: string): Promise<Note[]> {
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
  readonly commands: NotesCommands;
}

export interface NotesEnv {
  readonly store: NotesStore | undefined;
  readonly projections?: Pick<AppProjections, "register"> | undefined;
  readonly onIdentity?: ((listener: () => void) => () => void) | undefined;
  readonly city: string | (() => string);
  who(): string | undefined;
}

const rowOf = (n: Note): NoteRow => ({
  key: n.header.key,
  text: typeof n.body?.text === "string" ? n.body.text : undefined,
  at: Number(n.header.at),
  pending: n.pending,
  unkept: n.unkept,
});

function sameNotes(a: readonly NoteRow[], b: readonly NoteRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.key !== y.key || x.text !== y.text || x.at !== y.at || x.pending !== y.pending || x.unkept !== y.unkept) {
      return false;
    }
  }
  return true;
}

function kept(was: Notes, next: Notes): Notes {
  const list = sameNotes(was.list, next.list) ? was.list : next.list;
  return list === was.list && next.by === was.by && next.ready === was.ready ? was : { ...next, list };
}

export interface FoldedNote extends NoteRow {
  readonly by: string;
  readonly cid: string;
}

export function notesUnit(type = NOTE_TYPE): Unit<Paths<FoldedNote>, readonly FoldedNote[]> {
  return {
    key: "app-notes.notes",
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
  const resolveCity = (): string => (typeof env.city === "function" ? env.city() : env.city);
  const notes = cell<Notes>({ by: store ? env.who() : undefined, ready: false, list: [] });
  let reading: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  let woken = false;
  let subscribers = 0;
  let activeUnit: ProjectionSource<readonly FoldedNote[]> | undefined;
  let unsubUnit: (() => void) | undefined;
  let wantedScope = "";
  let disposed = false;

  const getUnit = (): ProjectionSource<readonly FoldedNote[]> | undefined => {
    if (disposed || !store) return undefined;
    activeUnit ??= env.projections?.register(notesUnit(NOTE_TYPE));
    return activeUnit;
  };

  const read = async (): Promise<Notes> => {
    const by = store ? env.who() : undefined;
    if (!store || by === undefined) {
      wantedScope = "";
      return { by: undefined, ready: true, list: [] };
    }
    if (typeof store.want === "function") {
      const city = resolveCity();
      const scope = `${by}\u0000${city}`;
      if (wantedScope !== scope) {
        wantedScope = scope;
        void store.want({ by, type: NOTE_TYPE }).catch(() => undefined);
        if (city !== "") void store.want({ to: city, by, type: NOTE_TYPE }).catch(() => undefined);
      }
    }
    const unit = getUnit();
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
    if (disposed) return Promise.resolve();
    if (reading === undefined) {
      reading = (async () => {
        try {
          const loaded = await read();
          const currentBy = store ? env.who() : undefined;
          if (!disposed && loaded.by === currentBy) notes.set(kept(notes.getSnapshot(), loaded));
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

  const ensureUnitWatch = (): void => {
    if (disposed || unsubUnit !== undefined) return;
    const unit = getUnit();
    if (!unit) return;
    let first = true;
    unsubUnit = unit.subscribe(() => {
      if (first) {
        first = false;
        return;
      }
      changed();
    });
  };

  const wake = (): void => {
    if (disposed) return;
    const was = notes.getSnapshot();
    const by = store ? env.who() : undefined;
    if (by !== was.by) {
      wantedScope = "";
      notes.set({ by, ready: by === undefined, list: [] });
    }
    if (!woken) {
      woken = true;
      reload();
    }
  };

  const changed = (): void => {
    if (disposed) return;
    const was = notes.getSnapshot();
    const by = store ? env.who() : undefined;
    if (by !== was.by) {
      wantedScope = "";
      notes.set({ by, ready: by === undefined, list: [] });
    }
    if (woken || subscribers > 0) reload();
  };

  const unid = env.onIdentity?.(changed);

  const list = async (): Promise<readonly NoteRow[]> => {
    woken = true;
    await load();
    return notes.getSnapshot().list;
  };
  const write = async (text: string): Promise<NoteWrite> => {
    if (!store || env.who() === undefined) throw new Error("Sign in first.");
    woken = true;
    const result = await saveNote(store, NOTE_TYPE, resolveCity(), text);
    await load();
    return result;
  };
  const remove = async (key: string): Promise<{ readonly removed: boolean }> => {
    const by = store ? env.who() : undefined;
    if (!store || by === undefined) throw new Error("Sign in first.");
    woken = true;
    const removed = await removeNote(store, NOTE_TYPE, resolveCity(), by, key);
    if (removed) await load();
    return { removed };
  };
  const commands = notesCommands({
    list,
    write,
    remove,
    signedIn: () => Boolean(store && env.who() !== undefined),
  });

  return {
    sources: {
      notes: {
        getSnapshot: () => {
          wake();
          return notes.getSnapshot();
        },
        subscribe: (listener) => {
          subscribers += 1;
          ensureUnitWatch();
          wake();
          const stopListener = notes.subscribe(listener);
          let stopped = false;
          return () => {
            if (stopped) return;
            stopped = true;
            stopListener();
            subscribers = Math.max(0, subscribers - 1);
            if (subscribers === 0) {
              unsubUnit?.();
              unsubUnit = undefined;
              activeUnit?.dispose();
              activeUnit = undefined;
              woken = false;
            }
          };
        },
      },
    },
    commands,
    stop() {
      disposed = true;
      wantedScope = "";
      unsubUnit?.();
      unsubUnit = undefined;
      activeUnit?.dispose();
      activeUnit = undefined;
      unid?.();
    },
  };
}
