import type { SourceSummary } from "./lib/health/db/batches.ts";

const DAY = 86_400_000;
const REMIND_AFTER_DAYS = 5;
const REMIND_AFTER_RECORDS = 3;
const REMIND_ANYWAY_DAYS = 30;
/** How long 「稍后」 keeps the reminder away */
export const LATER_MS = DAY;

const KEY = "backup-reminder";

/** What this device keeps about backups, in its own page storage, cleared with the rest of its data */
export interface BackupNote {
  /** When a backup was last exported (ms) */
  at: number | null;
  /** The records 「管理数据」 counted then */
  records: number;
  /** When the newest of those records came in (ms) */
  newest: number | null;
  /** When 「稍后」 was last chosen (ms) */
  later: number | null;
}

interface Tally {
  records: number;
  first: number | null;
  last: number | null;
}

/** A reminder worth showing: whole days without a backup, and records added in them */
export interface Due {
  days: number;
  added: number;
  /** No backup was ever exported on this device */
  never: boolean;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** A kept note, or an empty one for anything unreadable */
export function readNote(x: unknown): BackupNote {
  const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  return { at: num(o.at), records: Math.max(0, num(o.records) ?? 0), newest: num(o.newest), later: num(o.later) };
}

/** The records 「管理数据」 shows, summed over its sources, and the oldest and newest times among them */
export function tallyOf(list: readonly SourceSummary[]): Tally {
  let first: number | null = null;
  let last: number | null = null;
  for (const s of list) {
    if (s.first !== null && (first === null || s.first < first)) first = s.first;
    if (s.last !== null && (last === null || s.last > last)) last = s.last;
  }
  return { records: list.reduce((n, s) => n + s.batches, 0), first, last };
}

/**
 * Whether to remind: more than 5 days since the last backup (or the first record, for a device that never backed up),
 * and since then more than 3 records added, or any record added after more than 30 days; never within a day of 「稍后」
 */
export function dueOf(note: BackupNote, tally: Tally, now: number): Due | null {
  if (note.later !== null && now - note.later < LATER_MS && now >= note.later) return null;
  const at = note.at !== null && note.at <= now ? note.at : null;
  const since = at ?? tally.first;
  if (since === null) return null;
  const counted = Math.max(0, tally.records - (note.at === null ? 0 : note.records));
  const newer = note.at !== null && tally.last !== null && (note.newest === null || tally.last > note.newest);
  const added = Math.max(counted, newer ? 1 : 0);
  const age = now - since;
  if (added === 0 || age <= REMIND_AFTER_DAYS * DAY) return null;
  if (added <= REMIND_AFTER_RECORDS && age <= REMIND_ANYWAY_DAYS * DAY) return null;
  return { days: Math.floor(age / DAY), added, never: note.at === null };
}

interface NoteStore {
  get(key: string): Promise<unknown>;
  set(key: string, json: unknown): Promise<unknown>;
}

/** Reading and changing the backup note */
export interface BackupNotes {
  read(): Promise<BackupNote>;
  /** A backup was exported now, holding the records of this tally */
  backedUp(now: number, tally: Tally): Promise<void>;
  /** 「稍后」 was chosen now */
  later(now: number): Promise<void>;
}

export function backupNotes(kept: NoteStore): BackupNotes {
  const read = async () => readNote(await kept.get(KEY).catch(() => undefined));
  return {
    read,
    async backedUp(now, tally) {
      await kept.set(KEY, { ...(await read()), at: now, records: tally.records, newest: tally.last, later: null });
    },
    async later(now) {
      await kept.set(KEY, { ...(await read()), later: now });
    },
  };
}
