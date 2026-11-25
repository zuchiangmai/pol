// data-backup.ts on throwaway directories: what a snapshot holds, what the
// next one shares with it, how many are kept, what the status file says, and
// what comes back from a restore.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { backup, expired, restore, roomFor, verify } from "./data-backup.ts";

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

test("a snapshot holds every file of the data directory, and a restore into an empty directory gives them back", async () => {
  put("city.json", '{"did":"did:zu:city"}\n', 0o600);
  put("blobs/1f/bafkreiexample", "picture");
  put("svc-keys/a city.json", "{}\n");

  const status = await backup(data, root, day(25));

  expect(status).toMatchObject({ ok: true, snapshot: "20261125T203000Z", snapshotAt: "2026-11-25T20:30:00.000Z" });
  const snapshot = join(root, "20261125T203000Z");
  expect(tree(join(snapshot, "data"))).toEqual(tree(data));

  const target = join(tmp, "restored");
  restore(snapshot, target);
  expect(tree(target)).toEqual(tree(data));
  // The city's keys come back for their owner only, and writable again.
  expect(statSync(join(target, "city.json")).mode & 0o777).toBe(0o600);
});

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

test("a file rewritten with the same size is stored again", async () => {
  put("city.json", "aaaa\n");
  await backup(data, root, day(24));
  put("city.json", "bbbb\n");
  // The same length, written a moment later: only the time of the change tells them apart.
  utimesSync(join(data, "city.json"), new Date(), new Date(Date.now() + 5000));
  await backup(data, root, day(25));

  expect(tree(join(root, "20261124T203000Z", "data"))).toEqual(["city.json: aaaa\n"]);
  expect(tree(join(root, "20261125T203000Z", "data"))).toEqual(["city.json: bbbb\n"]);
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

test("a SQLite file nothing was written to is not stored again; one that got a row is", async () => {
  const quiet = openStore("handles.sqlite");
  const busy = openStore("actors/69/did:zu:someone/store.sqlite");
  try {
    busy.exec("insert into records (v) values ('first')");
    await backup(data, root, day(24));
    busy.exec("insert into records (v) values ('second')");
    await backup(data, root, day(25));
  } finally {
    quiet.close();
    busy.close();
  }

  const first = join(root, "20261124T203000Z", "data");
  const second = join(root, "20261125T203000Z", "data");
  expect(statSync(join(second, "handles.sqlite")).ino).toBe(statSync(join(first, "handles.sqlite")).ino);
  expect(statSync(join(second, "actors/69/did:zu:someone/store.sqlite")).ino).not.toBe(
    statSync(join(first, "actors/69/did:zu:someone/store.sqlite")).ino,
  );
});

test("an upload still arriving (blobs/tmp) is left out", async () => {
  put("blobs/tmp/0123456789abcdef", "half a pict");
  put("blobs/1f/bafkreiexample", "picture");
  await backup(data, root, day(25));

  expect(files(join(root, "20261125T203000Z", "data"))).toEqual(["blobs/1f/bafkreiexample"]);
});

test("expired: every snapshot but the newest seven, whatever order they are listed in", () => {
  const names = ["20261125T203000Z", "20261117T203000Z", "20261119T203000Z", "20261118T203000Z"];
  const week = ["20261120T203000Z", "20261121T203000Z", "20261122T203000Z", "20261123T203000Z", "20261124T203000Z"];
  expect(expired([...names, ...week], 7)).toEqual(["20261117T203000Z", "20261118T203000Z"]);
  expect(expired(week, 7)).toEqual([]);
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

test("with no data directory there is no snapshot, and last.json says why", async () => {
  const status = await backup(join(tmp, "nowhere"), root, day(25));

  expect(status).toMatchObject({ ok: false, snapshot: null, snapshotAt: null, kept: 0 });
  expect(status.error).toContain(join(tmp, "nowhere"));
});

test("a backup root inside the data directory is refused, and nothing is written there", async () => {
  put("city.json", "the city's keys\n");

  await expect(backup(data, join(data, "backups"), day(25))).rejects.toThrow("inside");
  expect(readdirSync(data)).toEqual(["city.json"]);
});

test("anyone on the machine may read last.json; a snapshot is for the account that made it", async () => {
  put("city.json", "the city's keys\n", 0o600);
  await backup(data, root, day(25));

  expect(statSync(join(root, "last.json")).mode & 0o777).toBe(0o644);
  expect(statSync(join(root, "20261125T203000Z")).mode & 0o777).toBe(0o700);
  expect(statSync(join(root, "20261125T203000Z", "data", "city.json")).mode & 0o777).toBe(0o400);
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

test("a restore goes into an empty directory only", async () => {
  put("city.json", "the city's keys\n");
  await backup(data, root, day(25));

  expect(() => restore(join(root, "20261125T203000Z"), data)).toThrow("not empty");
  expect(tree(data)).toEqual(["city.json: the city's keys\n"]);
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

test("roomFor: a snapshot needs the room of what it will copy and a tenth to spare", () => {
  expect(roomFor(1000, 1101)).toBe(true);
  expect(roomFor(1000, 1100)).toBe(false);
  expect(roomFor(1000, 900)).toBe(false);
  expect(roomFor(0, 1)).toBe(true);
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

test("a link in the data directory fails the run: what it points to would be left out without a word", async () => {
  put("city.json", "the city's keys\n");
  mkdirSync(join(tmp, "elsewhere"));
  symlinkSync(join(tmp, "elsewhere"), join(data, "blobs"));

  const status = await backup(data, root, day(25));

  expect(status).toMatchObject({ ok: false, snapshot: null });
  expect(status.error).toContain("blobs");
});

test("a damaged earlier snapshot does not stop the next one: what cannot be shared with it is copied", async () => {
  put("city.json", "the city's keys\n");
  put("blobs/1f/bafkreiexample", "picture");
  const quiet = openStore("handles.sqlite");
  try {
    await backup(data, root, day(23));
    rmSync(join(root, "20261123T203000Z", "data", "blobs/1f/bafkreiexample"));
    rmSync(join(root, "20261123T203000Z", "data", "handles.sqlite"));
    expect(await backup(data, root, day(24))).toMatchObject({ ok: true, snapshot: "20261124T203000Z" });
    verify(join(root, "20261124T203000Z"), data);

    rmSync(join(root, "20261124T203000Z", "MANIFEST.sha256"));
    expect(await backup(data, root, day(25))).toMatchObject({ ok: true, snapshot: "20261125T203000Z" });
    verify(join(root, "20261125T203000Z"), data);
  } finally {
    quiet.close();
  }
});

test("the preview's unit runs a script that is in the release, on the directory the preview's host keeps its data in", () => {
  const repo = join(import.meta.dirname, "..");
  const unit = readFileSync(join(repo, "deploy/polis.exe.xyz/pol-backup.service"), "utf8");
  const [script, command, dataDir, backupRoot] = (/^ExecStart=(.+)$/m.exec(unit)?.[1] ?? "").split(" ").slice(-4);
  expect(/^WorkingDirectory=(.+)$/m.exec(unit)?.[1]).toBe("/srv/pol");
  expect(script !== undefined && existsSync(join(repo, script))).toBe(true);
  expect(command).toBe("run");

  // Where the host writes is said by the preview's layer, not by the unit.
  const layer: { patches: { config?: { data?: string; keyFile?: string } }[] } = JSON.parse(
    readFileSync(join(repo, "deploy/polis.exe.xyz/layer.json"), "utf8"),
  );
  const dirs = new Set(layer.patches.flatMap((patch) => (patch.config?.data === undefined ? [] : [patch.config.data])));
  expect([...dirs]).toEqual([dataDir]);
  expect(layer.patches.flatMap((patch) => patch.config?.keyFile ?? [])).toEqual([`${dataDir}/city.json`]);
  expect(backupRoot).toBe("/srv/pol-backups");

  const timer = readFileSync(join(repo, "deploy/polis.exe.xyz/pol-backup.timer"), "utf8");
  expect(timer).toMatch(/^OnCalendar=\*-\*-\* \d\d:\d\d:\d\d UTC$/m);
  expect(timer).toMatch(/^Persistent=true$/m);
});
