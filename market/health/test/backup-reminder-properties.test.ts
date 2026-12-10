import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type BackupNote, backupNotes, dueOf, tallyOf } from "../src/client/export/backup-reminder.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1);

const arbNow = fc.integer({ min: T0, max: T0 + 400 * DAY });
const arbAgo = fc.integer({ min: 0, max: 400 * DAY });
const arbCount = fc.integer({ min: 0, max: 60 });
const arbSource = fc.record({
  connector: fc.constantFrom("ocr", "manual", "apple", "whoop"),
  batches: fc.integer({ min: 0, max: 20 }),
  first: fc.option(fc.integer({ min: T0 - 400 * DAY, max: T0 }), { nil: null }),
  last: fc.option(fc.integer({ min: T0 - 400 * DAY, max: T0 }), { nil: null }),
});

describe("the backup reminder, over generated notes and tallies", () => {
  it("sums the records of every source and takes the oldest and the newest time among them (fix 72a67d6c5)", () => {
    fc.assert(
      fc.property(fc.array(arbSource, { maxLength: 6 }), (list) => {
        const firsts = list.flatMap((s) => (s.first === null ? [] : [s.first]));
        const lasts = list.flatMap((s) => (s.last === null ? [] : [s.last]));
        expect(tallyOf(list)).toEqual({
          records: list.reduce((n, s) => n + s.batches, 0),
          first: firsts.length ? Math.min(...firsts) : null,
          last: lasts.length ? Math.max(...lasts) : null,
        });
      }),
      { numRuns: 200 },
    );
  });

  it("reminds after more than 30 days whenever a record is newer than the newest one backed up, whatever the counts (fix 72a67d6c5)", () => {
    fc.assert(
      fc.property(
        arbNow,
        fc.integer({ min: 30 * DAY + 1, max: 400 * DAY }),
        arbAgo,
        fc.integer({ min: 1, max: 30 * DAY }),
        arbCount,
        arbCount,
        (now, age, before, after, backedUp, held) => {
          const at = now - age;
          const note: BackupNote = { at, records: backedUp, newest: at - before, later: null };
          const due = dueOf(note, { records: held, first: at - before, last: at - before + after }, now);
          expect(due).toEqual({ days: Math.floor(age / DAY), added: Math.max(1, held - backedUp), never: false });
        },
      ),
      { numRuns: 200 },
    );
  });

  it("counts from the first record when the backup time is ahead of the clock, instead of never reminding (fix 72a67d6c5)", () => {
    fc.assert(
      fc.property(
        arbNow,
        fc.integer({ min: 1, max: 400 * DAY }),
        fc.integer({ min: 30 * DAY + 1, max: 400 * DAY }),
        arbCount,
        fc.integer({ min: 1, max: 60 }),
        (now, ahead, age, backedUp, more) => {
          const note: BackupNote = { at: now + ahead, records: backedUp, newest: now - age, later: null };
          const due = dueOf(note, { records: backedUp + more, first: now - age, last: now - age }, now);
          expect(due).toEqual({ days: Math.floor(age / DAY), added: more, never: false });
        },
      ),
      { numRuns: 200 },
    );
  });

  it("stays quiet after a backup until a record changes, however long that takes (fix 72a67d6c5)", async () => {
    await fc.assert(
      fc.asyncProperty(
        arbNow,
        fc.array(arbSource, { maxLength: 6 }),
        arbAgo,
        fc.integer({ min: 30 * DAY + 1, max: 400 * DAY }),
        async (now, list, wait, long) => {
          const kept = new Map<string, unknown>();
          const notes = backupNotes({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v) });
          const tally = tallyOf(list);
          await notes.backedUp(now, tally);
          const note = await notes.read();
          expect(dueOf(note, tally, now + wait)).toBeNull();
          expect(dueOf(note, { ...tally, last: now + 1 }, now + long)).not.toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });
});
