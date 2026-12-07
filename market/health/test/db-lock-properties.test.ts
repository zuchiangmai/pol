import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createDbClient, type WorkerLike } from "../src/client/db/client.ts";
import { getDbKey, type KeyLocks } from "../src/client/db/key.ts";
import { boxOf } from "../src/client/lib/box.ts";
import { spaceScratch } from "../src/client/scratch.ts";

const ME = "did:zu:test-person";

const turns = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise((done) => setImmediate(done));
};

function device(waits: readonly number[] = []) {
  const kept = new Map<string, string>();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const sets: string[] = [];
  let asked = 0;
  const wait = (): Promise<void> => turns(waits.length === 0 ? 0 : (waits[asked++ % waits.length] ?? 0));
  const scratch = spaceScratch({
    get: async (k) => {
      await wait();
      return kept.get(k);
    },
    set: async (k, json) => {
      await wait();
      sets.push(k);
      if (json === undefined) kept.delete(k);
      else kept.set(k, json);
    },
  });
  return { os: { me: () => ({ id: ME, name: "" }), scratch, box: boxOf(async () => secret.slice()) }, sets };
}

function oneLockManager(): KeyLocks {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, fn: () => Promise<T>): Promise<T> {
      const run = (tails.get(name) ?? Promise.resolve()).then(fn, fn);
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
}

describe("the database key on first use", () => {
  it("is made once however many tabs ask at the same moment and however slow the storage answers each of them: all get the one key that is kept (fix 7000545eb)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 5 }), fc.array(fc.nat(6), { maxLength: 8 }), async (tabs, waits) => {
        const { os, sets } = device(waits);
        const locks = oneLockManager();
        const keys = await Promise.all(Array.from({ length: tabs }, () => getDbKey(os, locks)));
        expect(new Set(keys).size).toBe(1);
        expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
        expect(sets).toHaveLength(1);
        expect(await getDbKey(os, locks)).toBe(keys[0]);
        expect(sets).toHaveLength(1);
      }),
      { numRuns: 60 },
    );
  });
});

function workers() {
  let holder: object | null = null;
  let refused = 0;
  const later: (() => void)[] = [];
  const spawn = (): WorkerLike => {
    const me = {};
    const free = (): void => {
      if (holder === me) holder = null;
    };
    const w: WorkerLike = {
      onmessage: null,
      onerror: null,
      terminate() {
        later.push(free);
      },
      postMessage(m) {
        if ((m as { close?: unknown }).close) {
          later.push(() => {
            free();
            w.onmessage?.({ data: { evt: "closed" } });
          });
          return;
        }
        if (!(m as { init?: unknown }).init) return;
        const got = holder === null;
        if (got) holder = me;
        else refused++;
        queueMicrotask(() => w.onmessage?.({ data: got ? { evt: "ready" } : { evt: "fail", code: "busy" } }));
      },
    };
    return w;
  };
  return {
    spawn,
    finish: () => {
      for (const step of later.splice(0)) step();
    },
    refused: () => refused,
    held: () => holder !== null,
  };
}

describe("closing and opening again in one tab", () => {
  it("never finds its own lock still held: after each close, the next open waits for the closing worker to let go, however many times it is asked to open and however late the closing worker answers; once closed for good the lock is free (fix 7000545eb)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(fc.constantFrom("open", "finish", "settle"), { maxLength: 6 }), { minLength: 1, maxLength: 4 }),
        async (cycles) => {
          const world = workers();
          const db = createDbClient({
            os: device().os,
            spawn: world.spawn,
            storage: {},
            hold: () => () => undefined,
            hasDb: async () => false,
            closeMs: 60_000,
          });
          const drained = async (wait: Promise<unknown>): Promise<void> => {
            let over = false;
            void wait.then(() => {
              over = true;
            });
            while (!over) {
              await settle();
              world.finish();
            }
          };
          for (const steps of cycles) {
            const opened = db.open();
            await drained(opened);
            expect(await opened).toMatchObject({ state: "ready" });
            void db.close();
            for (const step of steps) {
              if (step === "open") void db.open();
              else if (step === "finish") world.finish();
              else await settle();
            }
          }
          const opened = db.open();
          await drained(opened);
          expect(await opened).toMatchObject({ state: "ready" });
          expect(world.refused()).toBe(0);
          await drained(db.close());
          await settle();
          world.finish();
          expect(world.held()).toBe(false);
        },
      ),
      { numRuns: 60 },
    );
  });
});
