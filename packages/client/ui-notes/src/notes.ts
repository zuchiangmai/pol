// 日志's notes (index.ts notes): what is written and what is read back, in one
// place, so the two stay one pair. A note is a NOTE_TYPE record signed by the
// person to the city, at a fresh key; the list is every note of theirs this
// device holds, newest first: kept or on its way (`pending`), and the ones the
// city would not keep, which stay on this device and say so (`unkept`).

import type { RecordClient } from "@pol/device";
import { type Header, randomKey, type ValueMap } from "@pol/zu";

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

/** 日志's list under 我写的: a row per note; with none, the list is away and the line that says so (`none`) is shown. */
export function listNotes(list: HTMLElement, none: HTMLElement, rows: readonly Node[]): void {
  list.replaceChildren(...rows);
  list.hidden = rows.length === 0;
  none.hidden = rows.length > 0;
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
