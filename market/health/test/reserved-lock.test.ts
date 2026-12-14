import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type LockApi, trackReservedLock } from "../src/client/db/reserved-lock.ts";

const RESERVED = 2;
const FCNTL = 7;

function fakeSqlite(o: { fcntl?: number } = {}) {
  const mem = new Map<number, number>();
  const table: ((...a: number[]) => number)[] = [() => 0];
  const install = (fn: (...a: number[]) => number) => table.push(fn) - 1;
  const calls: string[] = [];
  const IO = 500;
  const FILE = 600;
  const methods = new Map<string, number>([
    ["xLock", install((f, n) => (calls.push(`lock ${f} ${n}`), 0))],
    ["xUnlock", install((f, n) => (calls.push(`unlock ${f} ${n}`), 0))],
    ["xCheckReservedLock", install((_f, out) => (mem.set(out, 1), 0))],
  ]);
  mem.set(FILE, IO);
  const dropped: string[] = [];
  let closed = 0;
  let sp = 1000;
  const api: LockApi = {
    oo1: {
      DB: class {
        pointer = 42;
        close() {
          closed++;
        }
      },
    },
    capi: {
      sqlite3_file_control(_db, _schema, op, out) {
        if (o.fcntl !== undefined) return o.fcntl;
        if (op !== FCNTL) return 1;
        mem.set(out, FILE);
        return 0;
      },
      sqlite3_io_methods: class {
        constructor(ptr: number) {
          if (ptr !== IO) throw new Error("bad struct");
        }
        get $xLock() {
          return methods.get("xLock") ?? 0;
        }
        set $xLock(v) {
          methods.set("xLock", v);
        }
        get $xUnlock() {
          return methods.get("xUnlock") ?? 0;
        }
        set $xUnlock(v) {
          methods.set("xUnlock", v);
        }
        get $xCheckReservedLock() {
          return methods.get("xCheckReservedLock") ?? 0;
        }
        set $xCheckReservedLock(v) {
          methods.set("xCheckReservedLock", v);
        }
      },
      SQLITE_FCNTL_FILE_POINTER: FCNTL,
      SQLITE_LOCK_RESERVED: RESERVED,
    },
    wasm: {
      pstack: {
        get pointer() {
          return sp;
        },
        allocPtr: () => (sp -= 4),
        restore(p) {
          sp = p;
        },
      },
      peekPtr: (p) => mem.get(p) ?? 0,
      poke32(p, v) {
        mem.set(p, v);
      },
      functionEntry: (p) => table[p],
      installFunction: (fn) => install(fn),
    },
  };
  const call = (name: string, ...a: number[]) => {
    const fn = table[methods.get(name) ?? 0];
    if (!fn) throw new Error(name);
    return fn(...a);
  };
  const reserved = (file: number) => {
    mem.delete(77);
    call("xCheckReservedLock", file, 77);
    return mem.get(77);
  };
  return { api, call, reserved, calls, dropped, closed: () => closed, stack: () => sp };
}

describe("the rollback of an interrupted write after the database is opened again", () => {
  it("reports a write lock only while this connection holds one, so a journal left by a closed tab is rolled back", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.boolean(), fc.integer({ min: 0, max: 4 }), fc.integer({ min: 1, max: 3 })), { maxLength: 30 }),
        (steps) => {
          const s = fakeSqlite();
          trackReservedLock(s.api, "health", (n) => s.dropped.push(n));
          const level = new Map<number, number>();
          for (const [up, n, file] of steps) {
            if (up) {
              s.call("xLock", file, n);
              level.set(file, Math.max(n, level.get(file) ?? 0));
            } else {
              s.call("xUnlock", file, n);
              if (n === 0) level.delete(file);
              else level.set(file, n);
            }
            for (const f of [1, 2, 3]) expect(s.reserved(f)).toBe((level.get(f) ?? 0) >= RESERVED ? 1 : 0);
          }
        },
      ),
    );
  });

  it("still takes and releases the real locks, removes the probe file and leaves the stack as it found it", () => {
    const s = fakeSqlite();
    const before = s.stack();
    trackReservedLock(s.api, "health", (n) => s.dropped.push(n));
    s.call("xLock", 9, 4);
    s.call("xUnlock", 9, 0);
    expect(s.calls).toEqual(["lock 9 4", "unlock 9 0"]);
    expect(s.dropped).toEqual(["/lock-probe"]);
    expect(s.closed()).toBe(1);
    expect(s.stack()).toBe(before);
  });

  it("is installed once per module even when asked again", () => {
    const s = fakeSqlite();
    trackReservedLock(s.api, "health", (n) => s.dropped.push(n));
    trackReservedLock(s.api, "health", (n) => s.dropped.push(n));
    expect(s.dropped).toEqual(["/lock-probe"]);
  });

  it("refuses to go on when the file cannot be reached, and still removes the probe file", () => {
    const s = fakeSqlite({ fcntl: 1 });
    expect(() => trackReservedLock(s.api, "health", (n) => s.dropped.push(n))).toThrow(/file pointer/);
    expect(s.dropped).toEqual(["/lock-probe"]);
    expect(s.closed()).toBe(1);
  });
});
