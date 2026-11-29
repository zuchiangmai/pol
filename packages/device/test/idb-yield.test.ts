import { afterEach, expect, test, vi } from "vitest";
import { IndexedDataDb } from "../src/data-db.ts";
import { IndexedFileDb } from "../src/file-db.ts";
import { IndexedDb } from "../src/record-db.ts";

interface Connection {
  readonly version: number;
  closed: boolean;
  onversionchange: (() => void) | null;
  readonly objectStoreNames: { contains(name: string): boolean };
  close(): void;
}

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
  await Promise.all(dbs.map((db) => (db as unknown as { db: Promise<unknown> }).db));
  expect(fake.open).toHaveLength(3);
  expect(fake.open.every((c) => !c.closed)).toBe(true);
  fake.deleteAsked();
  expect(fake.open.map((c) => c.closed)).toEqual([true, true, true]);
});
