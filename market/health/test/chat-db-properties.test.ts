import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { addMessage } from "../src/client/lib/health/db/chat.ts";
import { editManual, enterManual, removeManual } from "../src/client/lib/health/db/manual.ts";
import { mergeFrom, upgradeForMerge } from "../src/client/lib/health/db/merge.ts";
import { exportSubset } from "../src/client/lib/health/db/subset.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { uuidv7 } from "../src/client/lib/health/uuidv7.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const T = Date.now();
const W = "loinc:29463-7";
const HOUR = 3_600_000;
const dir = mkdtempSync(join(tmpdir(), "pol-chat-prop-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let files = 0;
function device(): NodeDb {
  const db = freshDb();
  seedMetrics(db);
  upgradeForMerge(db, T);
  return db;
}

function merge(from: NodeDb, to: NodeDb): void {
  const path = join(dir, `full-${files++}.db`);
  exportSubset(
    from,
    from.all<{ uid: string }>("SELECT uid FROM import").map((r) => r.uid),
    false,
    path,
    true,
  );
  mergeFrom(to, path, { now: T });
  rmSync(path, { force: true });
}

const atOf = (entry: number) => T - (entry + 1) * HOUR;
const answers = (db: NodeDb) =>
  db
    .all<{ uid: string }>("SELECT uid FROM chat_message WHERE role = 'assistant' ORDER BY uid")
    .map((r) => r.uid)
    .sort();

type Op = { kind: "edit" | "remove"; entry: number; merge: boolean };
const arbOps = (entries: number): fc.Arbitrary<Op[]> =>
  fc.array(
    fc.record({
      kind: fc.constantFrom("edit" as const, "edit" as const, "remove" as const),
      entry: fc.nat({ max: entries - 1 }),
      merge: fc.boolean(),
    }),
    { minLength: 1, maxLength: 4 },
  );
const arbCase = fc.integer({ min: 1, max: 3 }).chain((entries) =>
  fc.record({
    entries: fc.constant(entries),
    ops: arbOps(entries),
    cited: fc.array(fc.subarray([...Array(entries).keys()], { minLength: 1 }), { minLength: 1, maxLength: 3 }),
  }),
);

describe("answers that cite hand-entered values, over generated edits, removals and merges", () => {
  it("keeps an answer while every value it cites is still held, on this device and on one that merges in any order, and deletes it once one is removed (fix c0b5cfab1, fix 518670a35)", () => {
    fc.assert(
      fc.property(arbCase, ({ entries, ops, cited }) => {
        const a = device();
        const b = device();
        try {
          const uids = Array.from({ length: entries }, (_, k) => {
            const entered = enterManual(a, [{ metric: W, value: 70 + k, unit: "kg", at: { ms: atOf(k), tz_min: 480 } }], { now: T });
            return String(a.all<{ uid: string }>("SELECT uid FROM import WHERE id = ?", [entered.importId])[0]?.uid);
          });
          merge(a, b);
          const said = cited.map((list) => {
            const map = Object.fromEntries(
              list.map((k, i) => [
                `r${i + 1}`,
                { kind: "obs", import: uids[k], code: W, name: "体重", at: atOf(k), value: String(70 + k), unit: "kg", source: "手动" },
              ]),
            );
            const blocks = JSON.stringify([
              { type: "text", text: "体重 [r1]" },
              { type: "cites", map },
            ]);
            const here = { session_uid: uuidv7(), uid: uuidv7(), role: "assistant" as const, blocks };
            const there = { session_uid: uuidv7(), uid: uuidv7(), role: "assistant" as const, blocks };
            addMessage(a, here);
            addMessage(b, there);
            return { here: here.uid, there: there.uid, list };
          });
          const kept = (gone: ReadonlySet<number>) => said.filter((s) => s.list.every((k) => !gone.has(k)));
          const own = (gone: ReadonlySet<number>) =>
            kept(gone)
              .map((s) => s.here)
              .sort();
          const all = (gone: ReadonlySet<number>, known: ReadonlySet<number>) =>
            [...kept(gone).map((s) => s.there), ...kept(known).map((s) => s.here)].sort();
          const removed = new Set<number>();
          let seen = new Set<number>();
          let merged = false;
          ops.forEach((op, i) => {
            if (!removed.has(op.entry)) {
              const key = { code: W, start_ms: atOf(op.entry) };
              if (op.kind === "edit")
                editManual(
                  a,
                  key,
                  { metric: W, value: 80 + i + op.entry / 10, unit: "kg", at: { ms: atOf(op.entry), tz_min: 480 } },
                  { now: T },
                );
              else {
                removeManual(a, key, { now: T });
                removed.add(op.entry);
              }
            }
            expect(answers(a)).toEqual(own(removed));
            if (op.merge) {
              merge(a, b);
              seen = new Set(removed);
              merged = true;
            }
            expect(answers(b)).toEqual(
              merged
                ? all(seen, seen)
                : kept(seen)
                    .map((s) => s.there)
                    .sort(),
            );
          });
          merge(a, b);
          expect(answers(b)).toEqual(all(removed, removed));
        } finally {
          a.close();
          b.close();
        }
      }),
      { numRuns: 15 },
    );
  });
});
