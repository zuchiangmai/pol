// data-backup.ts on throwaway directories: what a snapshot holds, what the
// next one shares with it, how many are kept, what the status file says, and
// what comes back from a restore.

import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { backup, catalogFirst, copyData, push, restore, verify } from "./data-backup.ts";

let tmp: string;
let data: string;
let root: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "pol-data-backup-"));
  data = join(tmp, "data");
  root = join(tmp, "backups");
  mkdirSync(data);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** Writes a file under the data directory, making its folders. */
function put(path: string, content: string | Uint8Array, mode = 0o644): void {
  const file = join(data, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content, { mode });
}

/** The path of every file under a directory, sorted. */
function files(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) out.push(...files(join(dir, entry.name), `${path}/`));
    else out.push(path);
  }
  return out.sort();
}

/** Every file under a directory, as "path: content", sorted. */
function tree(dir: string): string[] {
  return files(dir).map((path) => `${path}: ${readFileSync(join(dir, path), "utf8")}`);
}

/** A person's store as the host keeps it: SQLite with a write-ahead log that is not folded back while the host runs. */
function openStore(path: string): DatabaseSync {
  mkdirSync(join(data, path, ".."), { recursive: true });
  const db = new DatabaseSync(join(data, path));
  db.exec(
    "pragma journal_mode = wal; pragma wal_autocheckpoint = 0; create table if not exists records (k integer primary key, v text) strict",
  );
  return db;
}

function rows(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(db.prepare("select count(*) as n from records").get()?.n);
  } finally {
    db.close();
  }
}

const day = (n: number): Date => new Date(Date.UTC(2026, 10, n, 20, 30, 0));

test("the next snapshot stores only what changed: an unchanged file is the same file on disk in both", async () => {
  put("blobs/1f/bafkreiexample", "picture");
  put("city.json", "first\n");
  put("gone.json", "removed before the second run\n");
  await backup(data, root, day(24));

  put("city.json", "second, and longer\n");
  put("blobs/2a/bafkreianother", "a new picture");
  rmSync(join(data, "gone.json"));
  await backup(data, root, day(25));

  const first = join(root, "20261124T203000Z", "data");
  const second = join(root, "20261125T203000Z", "data");
  expect(tree(second)).toEqual(tree(data));
  expect(tree(first)).toEqual(["blobs/1f/bafkreiexample: picture", "city.json: first\n", "gone.json: removed before the second run\n"]);
  expect(statSync(join(second, "blobs/1f/bafkreiexample")).ino).toBe(statSync(join(first, "blobs/1f/bafkreiexample")).ino);
  expect(statSync(join(second, "city.json")).ino).not.toBe(statSync(join(first, "city.json")).ino);
});

test("social account tokens, PKCE verifiers, and staged media are excluded from snapshots while scheduled queues are kept (zumind 0175)", async () => {
  put("city.json", "city-keys\n");
  put("social/did_zu_city/queue.json", '[{"id":"j1","status":"queued"}]\n');
  put("social/did_zu_city/pending.json", '{"s1":{"verifier":"secret-pkce"}}\n');
  put("social/did_zu_city/x/did_zu_ada/12345.json", '{"token":"x-access","refreshToken":"x-refresh"}\n');
  put("social/did_zu_city/media/bafkreistaged", "raw-image-bytes");

  expect(await backup(data, root, day(25))).toMatchObject({ ok: true, error: null });
  const snapshot = join(root, "20261125T203000Z");
  expect(files(join(snapshot, "data"))).toEqual(["city.json", "social/did_zu_city/queue.json"]);
  verify(snapshot, data);
});

test("a SQLite file the host has open is captured whole: rows still in its write-ahead log are in the copy, its side files are not", async () => {
  const store = "actors/69/did:zu:someone/store.sqlite";
  const live = openStore(store);
  try {
    const insert = live.prepare("insert into records (v) values (?)");
    for (let i = 0; i < 500; i++) insert.run(`record ${i}`);
    // The rows are in store.sqlite-wal; the file itself is still one empty page.
    expect(statSync(join(data, store)).size).toBe(4096);

    expect(await backup(data, root, day(25))).toMatchObject({ ok: true, error: null });
  } finally {
    live.close();
  }

  const snapshot = join(root, "20261125T203000Z");
  expect(files(join(snapshot, "data"))).toEqual([store]);
  const target = join(tmp, "restored");
  restore(snapshot, target);
  expect(files(target)).toEqual([store]);
  expect(rows(join(target, store))).toBe(500);
});

test("seven snapshots are kept: the eighth run removes the oldest, and what the others share with it stays", async () => {
  put("blobs/1f/bafkreiexample", "picture");
  let status = await backup(data, root, day(18));
  for (let n = 19; n <= 25; n++) status = await backup(data, root, day(n));

  expect(status).toMatchObject({ ok: true, snapshot: "20261125T203000Z", kept: 7 });
  expect(readdirSync(root).sort()).toEqual([
    "20261119T203000Z",
    "20261120T203000Z",
    "20261121T203000Z",
    "20261122T203000Z",
    "20261123T203000Z",
    "20261124T203000Z",
    "20261125T203000Z",
    "last.json",
  ]);
  expect(tree(join(root, "20261119T203000Z", "data"))).toEqual(["blobs/1f/bafkreiexample: picture"]);
  expect(statSync(join(root, "20261125T203000Z", "data", "blobs/1f/bafkreiexample")).nlink).toBe(7);
});

test("a run that fails says so in last.json, keeps the earlier snapshots, and leaves nothing half-made", async () => {
  put("city.json", "the city's keys\n");
  await backup(data, root, day(24));
  put("handles.sqlite", "not a database, whatever its name says");

  const status = await backup(data, root, day(25));

  expect(status).toMatchObject({ ok: false, snapshot: "20261124T203000Z", snapshotAt: "2026-11-24T20:30:00.000Z", kept: 1 });
  expect(status.error).toContain("handles.sqlite");
  expect(JSON.parse(readFileSync(join(root, "last.json"), "utf8"))).toEqual(status);
  expect(readdirSync(root).sort()).toEqual(["20261124T203000Z", "last.json"]);

  // Once the cause is gone, the next run is a snapshot again, and says so.
  rmSync(join(data, "handles.sqlite"));
  expect(await backup(data, root, day(26))).toMatchObject({ ok: true, error: null, snapshot: "20261126T203000Z", kept: 2 });
});

test("what a run that was killed left behind is removed by the next run and never counted", async () => {
  put("city.json", "the city's keys\n");
  mkdirSync(join(root, ".partial-20261124T203000Z", "data"), { recursive: true });
  writeFileSync(join(root, ".partial-20261124T203000Z", "data", "city.json"), "half\n");

  expect(await backup(data, root, day(25))).toMatchObject({ ok: true, snapshot: "20261125T203000Z", kept: 1 });
  expect(readdirSync(root).sort()).toEqual(["20261125T203000Z", "last.json"]);
});

test("verify: a snapshot as it was made passes; a changed byte, a missing file or an added file does not, and it is not restored", async () => {
  put("city.json", "the city's keys\n");
  put("blobs/1f/bafkreiexample", "picture");
  await backup(data, root, day(25));
  const snapshot = join(root, "20261125T203000Z");
  verify(snapshot);

  const blob = join(snapshot, "data", "blobs/1f/bafkreiexample");
  chmodSync(blob, 0o600);
  writeFileSync(blob, "pictuRe");
  expect(() => verify(snapshot)).toThrow("bafkreiexample");
  expect(() => restore(snapshot, join(tmp, "restored"))).toThrow("bafkreiexample");
  expect(readdirSync(tmp).sort()).toEqual(["backups", "data"]);

  writeFileSync(blob, "picture");
  verify(snapshot);
  writeFileSync(join(snapshot, "data", "added.json"), "{}");
  expect(() => verify(snapshot)).toThrow("added.json");
  rmSync(join(snapshot, "data", "added.json"));
  rmSync(join(snapshot, "data", "city.json"));
  expect(() => verify(snapshot)).toThrow("city.json");
});

test("verify against the data directory: passes while the data says what the snapshot says, whatever SQLite has yet to fold into its file", async () => {
  const store = "actors/69/did:zu:someone/store.sqlite";
  put("city.json", "the city's keys\n");
  const live = openStore(store);
  try {
    live.exec("insert into records (v) values ('first')");
    await backup(data, root, day(25));
    const snapshot = join(root, "20261125T203000Z");
    // The copy is not the bytes of store.sqlite (the row is in its log), yet it says the same.
    expect(readFileSync(join(snapshot, "data", store)).equals(readFileSync(join(data, store)))).toBe(false);
    verify(snapshot, data);

    live.exec("insert into records (v) values ('written after the snapshot')");
    expect(() => verify(snapshot, data)).toThrow("store.sqlite");
    live.exec("delete from records where v = 'written after the snapshot'");
    verify(snapshot, data);

    put("city.json", "other keys\n");
    expect(() => verify(snapshot, data)).toThrow("city.json");
    put("city.json", "the city's keys\n");
    put("blobs/2a/bafkreianother", "a new picture");
    expect(() => verify(snapshot, data)).toThrow("bafkreianother");
  } finally {
    live.close();
  }
});

test("without room on the disk for what changed, no snapshot is started; room for the change alone is enough", async () => {
  put("blobs/1f/bafkreiexample", "x".repeat(100_000));
  expect(await backup(data, root, day(23), () => 100_000)).toMatchObject({ ok: false, snapshot: null });
  expect(JSON.parse(readFileSync(join(root, "last.json"), "utf8")).error).toContain("free");
  expect(await backup(data, root, day(24), () => 200_000)).toMatchObject({ ok: true, snapshot: "20261124T203000Z" });

  // The picture is in the snapshot before and is not copied again: the new file is all that needs room.
  put("city.json", "the city's keys\n");
  expect(await backup(data, root, day(25), () => 1000)).toMatchObject({ ok: true, snapshot: "20261125T203000Z", kept: 2 });
});

test("the catalog is taken before the person stores, so the stores copied after it hold all it names", () => {
  expect(catalogFirst(["actors/69/did:zu:a/store.sqlite", "garden.sqlite", "catalog.sqlite", "actors/01/did:zu:b/store.sqlite"])).toEqual([
    "catalog.sqlite",
    "actors/01/did:zu:b/store.sqlite",
    "actors/69/did:zu:a/store.sqlite",
    "garden.sqlite",
  ]);
});

test("a working copy for a side host: databases taken whole, blobs linked to the same files, other files copied", async () => {
  const store = openStore("actors/69/did:zu:someone/store.sqlite");
  store.prepare("insert into records (v) values (?)").run("in the log only");
  put("blobs/1f/bafkreiexample", "picture");
  put("city.json", "keys\n");
  put("blobs/tmp/half", "an upload under way");
  const target = join(tmp, "smoke");
  expect(await copyData(data, target)).toEqual({ databases: 1, linked: 1, copied: 1 });
  store.close();
  expect(files(target)).toEqual(["actors/69/did:zu:someone/store.sqlite", "blobs/1f/bafkreiexample", "city.json"]);
  expect(rows(join(target, "actors/69/did:zu:someone/store.sqlite"))).toBe(1);
  expect(statSync(join(target, "blobs/1f/bafkreiexample")).ino).toBe(statSync(join(data, "blobs/1f/bafkreiexample")).ino);
  expect(statSync(join(target, "city.json")).ino).not.toBe(statSync(join(data, "city.json")).ino);
  writeFileSync(join(target, "city.json"), "changed by the side host\n");
  expect(readFileSync(join(data, "city.json"), "utf8")).toBe("keys\n");
  await expect(copyData(data, target)).rejects.toThrow("not empty");
});

test("the snapshots go to the destination set, or stay here when none is; pushed.json says which", async () => {
  put("city.json", "keys\n");
  await backup(data, root, day(24));
  const calls: string[][] = [];
  const ran = (args: string[]) => {
    calls.push(args);
    return { status: 0, stderr: "" };
  };
  expect(push(root, undefined, ran)).toMatchObject({ to: null, ok: true });
  expect(calls).toEqual([]);
  expect(push(root, "--rsh=evil", ran)).toMatchObject({ ok: false });
  expect(calls).toEqual([]);
  const to = "backup@vault.example:/srv/pol/zuchiangmai/";
  expect(push(root, to, ran)).toMatchObject({ to, ok: true, error: null });
  expect(calls[0]?.slice(-2)).toEqual([`${root}/`, to]);
  expect(calls[0]).toContain("-aH");
  const failed = push(root, to, () => ({ status: 255, stderr: "ssh: connect to host vault.example: Connection refused\n" }));
  expect(failed.ok).toBe(false);
  expect(failed.error).toContain("Connection refused");
  expect(JSON.parse(readFileSync(join(root, "pushed.json"), "utf8"))).toMatchObject({ to, ok: false });
});
