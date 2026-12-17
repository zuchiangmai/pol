import { encode, recordCid } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { opfsRecordSubdir, purgeOpfsRecordDb, recordCursor } from "../src/index.ts";
import { SqliteCore } from "../src/sqlite-core.ts";
import { openWasmSqlDriver, recordPragmas } from "../src/wasm-sqlite.ts";
import { loadWasm } from "./opfs-world.ts";
import { ALICE, BOB, bob, CITY, make, T } from "./rig.ts";

const NOTE = "pol/note";

test("only new public record caches use larger SQLite pages and existing stores reopen intact", async () => {
  const sqlite = await loadWasm();
  const filename = "/record-cache.db";
  const pub = recordPragmas(`pol-records:pub:${CITY}`);
  const personal = recordPragmas(`pol-records:${ALICE}`);
  const create = (pragmas: string, file: string) => openWasmSqlDriver(sqlite, { filename: file, pragmas });
  const pageSize = (db: ReturnType<typeof create>) => Number(db.prepare("pragma page_size").get()?.page_size);
  const fresh = create(pub, "/new-public.db");
  try {
    fresh.exec("create table entries(id integer primary key)");
    expect(pageSize(fresh)).toBe(32768);
    expect(Number(fresh.prepare("pragma synchronous").get()?.synchronous)).toBe(1);
  } finally {
    fresh.close();
  }
  const previous = create(personal, filename);
  try {
    expect(personal).not.toContain("page_size");
    previous.exec("pragma page_size=4096; create table saved(id integer primary key); insert into saved values (3)");
  } finally {
    previous.close();
  }
  const reopened = create(pub, filename);
  try {
    expect(pageSize(reopened)).toBe(4096);
    expect(Number(reopened.prepare("select id from saved").get()?.id)).toBe(3);
  } finally {
    reopened.close();
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("opfsRecordSubdir encodes colons and slashes collision-free and purgeOpfsRecordDb removes only the target account directory", async () => {
  const a = opfsRecordSubdir("pol-records:did:zu:ewvi7nxzyoun6zhxrhs64oiz");
  const b = opfsRecordSubdir("pol-records_did_zu_ewvi7nxzyoun6zhxrhs64oiz");
  expect(a).not.toBe(b);
  expect(a).toMatch(/^[a-zA-Z0-9._-]+$/);

  const removed: Array<[string, boolean]> = [];
  vi.stubGlobal("navigator", {
    storage: {
      async getDirectory() {
        return {
          async getDirectoryHandle(name: string) {
            expect(name).toBe("pol-records");
            return {
              async removeEntry(entry: string, opts?: { recursive?: boolean }) {
                removed.push([entry, opts?.recursive === true]);
              },
            };
          },
        };
      },
    },
  });
  await purgeOpfsRecordDb(`pol-records:${ALICE}`);
  expect(removed).toEqual([[opfsRecordSubdir(`pol-records:${ALICE}`), true]]);
});

test("WASM SQLite (`@aztec/sqlite3mc-wasm` + `SqliteCore`) executes paginated queries, binary-CID cursors, and local writes", async () => {
  const core = new SqliteCore(openWasmSqlDriver(await loadWasm()));
  try {
    const m1 = await make(bob, { by: BOB, type: NOTE, key: "n1", at: T + 10, to: CITY }, { text: "one" });
    const m2 = await make(bob, { by: BOB, type: NOTE, key: "n2", at: T + 20, to: CITY }, { text: "two" });
    const m1Edit = await make(
      bob,
      { by: BOB, type: NOTE, key: "n1", at: T + 30, to: CITY, prev: [recordCid(m1.header)] },
      { text: "one-v2" },
    );

    core.putAll({
      records: [m1, m2, m1Edit].map((m) => ({
        cid: m.id,
        header: encode(m.header),
        by: m.header.by,
        to: m.header.to ?? "",
        type: m.header.type,
        key: m.header.key,
        at: m.header.at,
        body: m.header.body?.toString() ?? "",
      })),
      bodies: [m1, m2, m1Edit].flatMap((m) => (m.body && m.header.body ? [[m.header.body.toString(), encode(m.body)] as const] : [])),
      dropped: [],
    });

    expect(core.open().ids).toEqual([]);
    expect(core.hasCids([m1.id, "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"])).toEqual(new Set([m1.id]));

    const p1 = core.queryCurrentPage({ to: CITY, type: "pol/*", limit: 1, nowMs: Date.now() });
    expect(p1.map((r) => [r.key, r.at])).toEqual([["n1", T + 30]]);

    const head = p1[0];
    if (!head) throw new Error("expected page 1 winner");
    const cursor = recordCursor(head.at, recordCid(m1Edit.header));
    expect(cursor).toContain(".");
    const p2 = core.queryCurrentPage({
      to: CITY,
      type: "pol/*",
      limit: 5,
      cursor: { at: BigInt(head.at), cidBytes: recordCid(m1Edit.header).bytes },
      nowMs: Date.now(),
    });
    expect(p2.map((r) => [r.key, r.at])).toEqual([["n2", T + 20]]);
    expect(core.negentropyItems({ to: CITY, type: "pol/*" })).toHaveLength(3);
  } finally {
    core.close();
  }
});
