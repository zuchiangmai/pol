import type { SourceSummary } from "../lib/health/db/batches.ts";
import { DAY_MS } from "../lib/health/time.ts";

const REMIND_AFTER_DAYS = 5;
const REMIND_AFTER_RECORDS = 3;
const REMIND_ANYWAY_DAYS = 30;
export const ASK_GAP_MS = 7 * DAY_MS;

const KEY = "backup-reminder";

export interface BackupNote {
  at: number | null;
  records: number;
  newest: number | null;
  later: number | null;
}

interface Tally {
  records: number;
  first: number | null;
  last: number | null;
}

export interface Due {
  days: number;
  added: number;
  never: boolean;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

export function readNote(x: unknown): BackupNote {
  const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  return { at: num(o.at), records: Math.max(0, num(o.records) ?? 0), newest: num(o.newest), later: num(o.later) };
}

export function tallyOf(list: readonly SourceSummary[]): Tally {
  let first: number | null = null;
  let last: number | null = null;
  for (const s of list) {
    if (s.first !== null && (first === null || s.first < first)) first = s.first;
    if (s.last !== null && (last === null || s.last > last)) last = s.last;
  }
  return { records: list.reduce((n, s) => n + s.batches, 0), first, last };
}

export function dueOf(note: BackupNote, tally: Tally, now: number): Due | null {
  if (note.later !== null && now - note.later < ASK_GAP_MS && now >= note.later) return null;
  const at = note.at !== null && note.at <= now ? note.at : null;
  const since = at ?? tally.first;
  if (since === null) return null;
  const counted = Math.max(0, tally.records - (note.at === null ? 0 : note.records));
  const newer = note.at !== null && tally.last !== null && (note.newest === null || tally.last > note.newest);
  const added = Math.max(counted, newer ? 1 : 0);
  const age = now - since;
  if (added === 0 || age <= REMIND_AFTER_DAYS * DAY_MS) return null;
  if (added <= REMIND_AFTER_RECORDS && age <= REMIND_ANYWAY_DAYS * DAY_MS) return null;
  return { days: Math.floor(age / DAY_MS), added, never: note.at === null };
}

interface NoteStore {
  get(key: string): Promise<unknown>;
  set(key: string, json: unknown): Promise<unknown>;
}

export interface BackupNotes {
  read(): Promise<BackupNote>;
  backedUp(now: number, tally: Tally): Promise<void>;
  asked(now: number): Promise<void>;
}

export function backupNotes(kept: NoteStore): BackupNotes {
  const read = async () => readNote(await kept.get(KEY).catch(() => undefined));
  return {
    read,
    async backedUp(now, tally) {
      await kept.set(KEY, { ...(await read()), at: now, records: tally.records, newest: tally.last, later: null });
    },
    async asked(now) {
      await kept.set(KEY, { ...(await read()), later: now });
    },
  };
}
