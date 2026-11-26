// The device's databases in IndexedDB let go when another page asks to delete
// or upgrade them (record-db.ts, file-db.ts, data-db.ts): a page left open
// must not hold every later open of the database up for good. A stand-in for
// IndexedDB that hands each open one connection and tells it of a delete.

import { afterEach, expect, test, vi } from "vitest";
import { IndexedDataDb } from "../src/data-db.ts";
import { IndexedFileDb } from "../src/file-db.ts";
import { IndexedDb } from "../src/record-db.ts";

interface Connection {
  /** At the shape the record database asks for, so that it keeps the connection it is handed first. */
  readonly version: number;
  closed: boolean;
  onversionchange: (() => void) | null;
  readonly objectStoreNames: { contains(name: string): boolean };
  close(): void;
}

/** Opens a connection per call and, like a browser, fires versionchange on each open one when a delete is asked. */
function standIn(): { readonly open: Connection[]; readonly idb: unknown; deleteAsked(): void } {
  const open: Connection[] = [];
  const idb = {
    open() {
      const conn: Connection = {
        version: 2,
        closed: false,
        onversionchange: null,
        objectStoreNames: { contains: () => true },
        close() {
          conn.closed = true;
        },
      };
      const req: { result?: Connection; onsuccess?: () => void; onupgradeneeded?: () => void; onerror?: () => void } = {};
      queueMicrotask(() => {
        req.result = conn;
        open.push(conn);
        req.onsuccess?.();
      });
      return req;
    },
  };
  return {
    open,
    idb,
    deleteAsked: () => {
      for (const conn of open) if (!conn.closed) conn.onversionchange?.();
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

test("the record, file and data databases each close their connection when another page asks to delete them", async () => {
  const fake = standIn();
  vi.stubGlobal("indexedDB", fake.idb);
  const dbs = [new IndexedDb("t-records"), new IndexedFileDb("t-files"), new IndexedDataDb("t-data")];
  // Each has opened its connection.
  await Promise.all(dbs.map((db) => (db as unknown as { db: Promise<unknown> }).db));
  expect(fake.open).toHaveLength(3);
  expect(fake.open.every((c) => !c.closed)).toBe(true);
  fake.deleteAsked();
  expect(fake.open.map((c) => c.closed)).toEqual([true, true, true]);
});
