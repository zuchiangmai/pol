import { expect, test } from "vitest";
import { ASK_GAP_MS, type BackupNote, backupNotes, dueOf, readNote, tallyOf } from "../src/client/export/backup-reminder.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1);
const never: BackupNote = { at: null, records: 0, newest: null, later: null };
const backed = (daysAgo: number, records: number, now = T0 + 40 * DAY): BackupNote => ({
  at: now - daysAgo * DAY,
  records,
  newest: now - daysAgo * DAY,
  later: null,
});

test("a reminder needs more than 5 days and more than 3 new records", () => {
  const now = T0 + 40 * DAY;
  expect(dueOf(backed(6, 10), { records: 14, first: T0, last: T0 }, now)).toEqual({ days: 6, added: 4, never: false });
  expect(dueOf(backed(5, 10), { records: 14, first: T0, last: T0 }, now)).toBeNull();
  expect(dueOf(backed(6, 10), { records: 13, first: T0, last: T0 }, now)).toBeNull();
});

test("after more than 30 days any new record is enough, and none at all never reminds", () => {
  const now = T0 + 40 * DAY;
  expect(dueOf(backed(31, 10), { records: 11, first: T0, last: T0 }, now)).toEqual({ days: 31, added: 1, never: false });
  expect(dueOf(backed(30, 10), { records: 11, first: T0, last: T0 }, now)).toBeNull();
  expect(dueOf(backed(300, 10), { records: 10, first: T0 - 400 * DAY, last: now - 300 * DAY }, now)).toBeNull();
  expect(dueOf(backed(300, 10), { records: 8, first: T0 - 400 * DAY, last: now - 301 * DAY }, now)).toBeNull();
});

test("a device that never backed up counts from its first record, and every record is new", () => {
  expect(dueOf(never, { records: 4, first: T0, last: T0 }, T0 + 6 * DAY)).toEqual({ days: 6, added: 4, never: true });
  expect(dueOf(never, { records: 4, first: T0, last: T0 }, T0 + 5 * DAY)).toBeNull();
  expect(dueOf(never, { records: 1, first: T0, last: T0 }, T0 + 31 * DAY)).toEqual({ days: 31, added: 1, never: true });
  expect(dueOf(never, { records: 0, first: null, last: null }, T0 + 100 * DAY)).toBeNull();
});

test("after it asks, the reminder stays away for 7 days, whatever the answer", () => {
  const now = T0 + 40 * DAY;
  const tally = { records: 20, first: T0, last: T0 };
  expect(dueOf({ ...backed(10, 1), later: now - ASK_GAP_MS + 1 }, tally, now)).toBeNull();
  expect(dueOf({ ...backed(10, 1), later: now - ASK_GAP_MS }, tally, now)).not.toBeNull();
});

test("the tally is the sum of the counts Manage Data shows, with the oldest and newest times among them", () => {
  expect(
    tallyOf([
      { connector: "ocr", batches: 3, last: T0 + 9, first: T0 + 2 },
      { connector: "manual", batches: 2, last: T0 + 5, first: T0 + 1 },
      { connector: "apple", batches: 1, last: null, first: null },
    ]),
  ).toEqual({ records: 6, first: T0 + 1, last: T0 + 9 });
  expect(tallyOf([])).toEqual({ records: 0, first: null, last: null });
});

test("a backup starts counting again and clears Later; anything unreadable reads as never backed up", async () => {
  const kept = new Map<string, unknown>();
  const notes = backupNotes({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v) });
  expect(await notes.read()).toEqual(never);
  await notes.asked(T0);
  expect(await notes.read()).toEqual({ at: null, records: 0, newest: null, later: T0 });
  await notes.backedUp(T0 + DAY, { records: 7, first: T0, last: T0 + 5 });
  expect(await notes.read()).toEqual({ at: T0 + DAY, records: 7, newest: T0 + 5, later: null });
  expect(dueOf(await notes.read(), { records: 7, first: T0, last: T0 }, T0 + 60 * DAY)).toBeNull();
  expect(readNote("x")).toEqual(never);
  expect(readNote({ at: "1", records: -3, later: Number.NaN })).toEqual(never);
});

test("records deleted and as many added still count as new, by the newest record's time", () => {
  const now = T0 + 40 * DAY;
  const note = backed(31, 10);
  expect(dueOf(note, { records: 10, first: T0, last: now - DAY }, now)).toEqual({ days: 31, added: 1, never: false });
  expect(dueOf(note, { records: 10, first: T0, last: note.newest }, now)).toBeNull();
});

test("a backup time ahead of the clock falls back to the first record instead of stopping reminders", () => {
  const now = T0 + 40 * DAY;
  const ahead: BackupNote = { at: now + 30 * DAY, records: 2, newest: T0, later: null };
  expect(dueOf(ahead, { records: 8, first: T0, last: now }, now)).toEqual({ days: 40, added: 6, never: false });
});
