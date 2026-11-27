// Daily snapshots of a host's data (the preview's, and production's: deploy/*/pol-backup.service). Keep seven
// complete directories, sharing unchanged files only with an earlier snapshot. Capture each SQLite database with its
// online backup API rather than copying the live file, the catalog first (catalogFirst). Also: a working copy of live
// data for a side host (`copy`, deploy/zuchiangmai.com/deploy.sh's smoke check), and the snapshots mirrored to
// another machine (`push`).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { pathToFileURL } from "node:url";

/** The status file's name under the backup root. */
export const STATUS_FILE = "last.json";
/** How many snapshots a backup root keeps: a week of daily ones. */
export const KEEP = 7;

/**
 * What <backup root>/last.json holds after every run. Anyone on the machine may read it; the snapshots themselves
 * are for the account that made them only.
 */
export interface BackupStatus {
  /** When the last run ended, ISO 8601 in UTC. */
  readonly at: string;
  /** Whether the last run made a snapshot. */
  readonly ok: boolean;
  /** Why the last run made none; null when it made one. */
  readonly error: string | null;
  /** The newest complete snapshot under the root after the run (its directory's name), null when there is none. */
  readonly snapshot: string | null;
  /** When that snapshot was started, ISO 8601 in UTC; null when there is none. */
  readonly snapshotAt: string | null;
  /** How many complete snapshots the root holds after the run. */
  readonly kept: number;
}

const MANIFEST = "MANIFEST.sha256";
const SEEN = "SOURCE.json";
const SNAPSHOT_NAME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

/** What the data directory said of a file when it was copied. */
interface Seen {
  readonly size: number;
  /** The time of last change, in milliseconds with their fraction, as `stat` gives it. */
  readonly mtimeMs: number;
}

/** Whether a file is the one the snapshot before holds: it was there, and has the size and the time of last change it had then. */
function unchanged(now: Seen, before: Seen | undefined): boolean {
  return before !== undefined && before.size === now.size && before.mtimeMs === now.mtimeMs;
}

/** How a file of the data directory is taken, by its path (the list at the top of this file). */
function kindOf(path: string): "database" | "file" | "skipped" {
  if (path.endsWith(".sqlite")) return "database";
  if (/\.sqlite-(wal|shm|journal)$/.test(path) || path.startsWith("blobs/tmp/")) return "skipped";
  return "file";
}

/**
 * The databases in the order they are taken: the city-wide catalog first. It is worked out from the person stores
 * (packages/host/src/storage.ts), so stores taken after it hold all it took in, and a host started on the copy only
 * takes in what came after; taken last, it could name records the copied stores lack, and those people would be
 * read again whole.
 */
export function catalogFirst(paths: readonly string[]): string[] {
  const rank = (path: string): number => (path === "catalog.sqlite" ? 0 : 1);
  return [...paths].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** The snapshots to remove so that the newest `keep` remain, oldest first. Names sort by their time. */
export function expired(names: readonly string[], keep: number): string[] {
  const oldestFirst = [...names].sort();
  return oldestFirst.slice(0, Math.max(0, oldestFirst.length - keep));
}

/** Whether a disk with `free` bytes has room for a snapshot that copies `need` bytes: the bytes and a tenth to spare. */
export function roomFor(need: number, free: number): boolean {
  return free > need + need / 10;
}

/** The bytes an unprivileged account may still write on the disk a directory is on. */
function freeBytes(dir: string): number {
  const disk = statfsSync(dir);
  return disk.bavail * disk.bsize;
}

/** The directory name of a snapshot started at this time: 20261125T203000Z. */
function nameOf(at: Date): string {
  return `${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

/** When the snapshot of this name was started, or undefined when it is not a snapshot's name. */
function timeOf(name: string): Date | undefined {
  const m = SNAPSHOT_NAME.exec(name);
  if (!m) return undefined;
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/** The complete snapshots under a backup root, oldest first. One still being made has another name and is not among them. */
function snapshots(root: string): string[] {
  return readdirSync(root)
    .filter((name) => timeOf(name) !== undefined)
    .sort();
}

/**
 * Every file under a directory as a path relative to it, with "/" between segments, sorted. Throws at anything that
 * is neither a file nor a folder: a link (a folder moved to another disk, say) would be left out without a word.
 */
function filesUnder(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) out.push(...filesUnder(join(dir, entry.name), `${path}/`));
    else if (entry.isFile()) out.push(path);
    else throw new Error(`${join(dir, entry.name)} is neither a file nor a folder; it is not known how to copy it`);
  }
  return out.sort();
}

function hashFile(path: string): string {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1 << 20);
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function copyInto(fromRoot: string, toRoot: string, path: string): string {
  const to = join(toRoot, path);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(join(fromRoot, path), to);
  return hashFile(to);
}

/** A manifest's lines: "<sha256>  ./<path>", as sha256sum writes and checks them. */
function writeManifest(file: string, hashes: ReadonlyMap<string, string>): void {
  // One line a file: a name with a line break in it could not be read back.
  const broken = [...hashes.keys()].find((path) => path.includes("\n"));
  if (broken !== undefined) throw new Error(`a file name with a line break cannot be listed: ${JSON.stringify(broken)}`);
  const lines = [...hashes].map(([path, hash]) => `${hash}  ./${path}\n`);
  writeFileSync(file, lines.join(""));
}

function readManifest(file: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line === "") continue;
    const m = /^([0-9a-f]{64}) {2}\.\/(.+)$/.exec(line);
    if (!m?.[1] || !m[2]) throw new Error(`${file} has a line that is not "<sha256>  ./<path>": ${line}`);
    out.set(m[2], m[1]);
  }
  return out;
}

/** Throws unless the directory holds exactly the files the manifest lists, each with the content it lists. */
function checkAgainst(manifest: ReadonlyMap<string, string>, dir: string): void {
  const found = filesUnder(dir);
  const extra = found.filter((path) => !manifest.has(path));
  if (extra.length > 0) throw new Error(`${dir} has files the manifest does not list: ${extra.slice(0, 5).join(", ")}`);
  for (const [path, hash] of manifest) {
    if (statSync(join(dir, path), { throwIfNoEntry: false }) === undefined) throw new Error(`${dir} lacks ${path}`);
    if (hashFile(join(dir, path)) !== hash) throw new Error(`${join(dir, path)} is not what the manifest lists`);
  }
}

function seenOf(file: string): Seen | undefined {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : undefined;
}

/**
 * Copies a file the host may be writing: when its size or time of last change moved while it was read, the copy is
 * made again. Returns undefined when the file is gone (the host removed it since it was listed).
 */
function copyStill(fromRoot: string, toRoot: string, path: string): { hash: string; seen: Seen } | undefined {
  for (let attempt = 0; attempt < 5; attempt++) {
    const seen = seenOf(join(fromRoot, path));
    if (seen === undefined) return undefined;
    rmSync(join(toRoot, path), { force: true });
    let hash: string;
    try {
      hash = copyInto(fromRoot, toRoot, path);
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "ENOENT" && seenOf(join(fromRoot, path)) === undefined) return undefined;
      throw err;
    }
    if (unchanged(seen, seenOf(join(fromRoot, path)))) return { hash, seen };
  }
  throw new Error(`${path} kept changing while it was copied`);
}

/**
 * Opens a database of a snapshot for reading without SQLite's locks or side files (`immutable=1`): a plain read-only
 * connection to a database in WAL mode would leave -wal and -shm files beside it.
 */
function openCopy(file: string): DatabaseSync {
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}

/** Takes a database the host may have open into a new file, as it stood at one moment. */
async function takeDatabase(from: string, to: string): Promise<void> {
  // Waits rather than fails when the host holds the file's lock for a write (the databases without a write-ahead log).
  try {
    const source = new DatabaseSync(from, { readOnly: true, timeout: 10_000 });
    try {
      // Every page in one step, in one read of the file: in steps, each write the host makes in between would start
      // the copy over, and a busy host could keep it from ever finishing.
      await sqliteBackup(source, to, { rate: -1 });
    } finally {
      source.close();
    }
  } catch (err) {
    throw new Error(`${from} could not be taken with SQLite's backup: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Takes a database the host may have open into a new file, as it stood at one moment, and checks the copy.
 * Returns the copy's SHA-256.
 */
async function copyDatabase(from: string, to: string): Promise<string> {
  await takeDatabase(from, to);
  const copy = openCopy(to);
  try {
    const said = copy.prepare("pragma integrity_check").get()?.integrity_check;
    if (said !== "ok") throw new Error(`the copy of ${from} does not pass SQLite's integrity check: ${String(said)}`);
  } finally {
    copy.close();
  }
  return hashFile(to);
}

/**
 * A digest of what a database says: its tables as they were declared and every row of each, whatever page the row
 * sits on and whether it has reached the file or is still in the write-ahead log.
 */
function contentOf(db: DatabaseSync): string {
  const all = createHash("sha256");
  const tables = db.prepare("select name, sql from sqlite_schema where type = 'table' and name not like 'sqlite_%' order by name").all();
  for (const table of tables) {
    all.update(`${String(table.name)}\n${String(table.sql)}\n`);
    const rows = db.prepare(`select * from "${String(table.name).replaceAll('"', '""')}"`);
    // Zu's integers are 64-bit; as numbers the large ones would not be read at all.
    rows.setReadBigInts(true);
    const digests: string[] = [];
    for (const row of rows.iterate()) {
      const one = createHash("sha256");
      for (const [column, value] of Object.entries(row)) {
        const bytes = value instanceof Uint8Array ? value : Buffer.from(String(value));
        one.update(`${column}\n${value === null ? "null" : typeof value}\n${bytes.length}\n`);
        one.update(bytes);
      }
      digests.push(one.digest("hex"));
    }
    // Rows in no order: a copy may hand them out in another.
    all.update(digests.sort().join("\n"));
  }
  return all.digest("hex");
}

/** What the snapshot before holds, for the next one to share with. */
interface Earlier {
  readonly data: string;
  readonly hashes: ReadonlyMap<string, string>;
  readonly seen: Readonly<Record<string, Seen>>;
}

/**
 * The newest complete snapshot under a root, or undefined when there is none, or its lists cannot be read: the
 * next snapshot then shares nothing and copies everything, which a damaged snapshot must not prevent.
 */
function earlier(root: string): Earlier | undefined {
  const name = snapshots(root).at(-1);
  if (name === undefined) return undefined;
  try {
    return {
      data: join(root, name, "data"),
      hashes: readManifest(join(root, name, MANIFEST)),
      seen: JSON.parse(readFileSync(join(root, name, SEEN), "utf8")),
    };
  } catch {
    return undefined;
  }
}

/** Makes one snapshot of `data` under `root`, named after `now`. */
async function snapshot(data: string, root: string, now: Date, free: (dir: string) => number): Promise<void> {
  if (!statSync(data, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`there is no data directory ${data}`);
  const name = nameOf(now);
  if (statSync(join(root, name), { throwIfNoEntry: false }) !== undefined) throw new Error(`${join(root, name)} exists already`);
  const partial = join(root, `.partial-${name}`);
  const copy = join(partial, "data");
  const scratch = join(partial, "scratch.sqlite");
  const before = earlier(root);
  /** Whether the snapshot before holds this file as it is now, so that a link to its copy will do. */
  const held = (path: string, here: Seen): boolean =>
    before?.hashes.has(path) === true &&
    unchanged(here, before.seen[path]) &&
    (path.startsWith("blobs/") || before.hashes.get(path) === hashFile(join(data, path)));
  /** Gives the new snapshot the earlier one's copy of a file; false when that copy is not there to link to. */
  const share = (path: string): boolean => {
    if (before === undefined) return false;
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    try {
      linkSync(join(before.data, path), join(copy, path));
      return true;
    } catch {
      return false;
    }
  };
  const listed = filesUnder(data);

  // What this run will write at most: every database (which of them come out as before is only known once they are
  // taken) and each file the snapshot before does not hold as it is now.
  let need = 0;
  for (const path of listed) {
    const here = seenOf(join(data, path));
    if (here === undefined) continue;
    if (kindOf(path) === "database") need += here.size + (seenOf(join(data, `${path}-wal`))?.size ?? 0);
    else if (kindOf(path) === "file" && !held(path, here)) need += here.size;
  }
  const room = free(root);
  const mib = (bytes: number): string => (bytes / (1 << 20)).toFixed(1);
  if (!roomFor(need, room)) {
    throw new Error(`${root} has ${mib(room)} MiB free; this snapshot copies up to ${mib(need)} MiB and needs a tenth to spare`);
  }

  // The data holds the city's keys: a snapshot is for the account that made it only.
  mkdirSync(partial, { mode: 0o700 });
  mkdirSync(copy);
  const hashes = new Map<string, string>();
  const seen: Record<string, Seen> = {};

  for (const path of catalogFirst(listed.filter((p) => kindOf(p) === "database"))) {
    const mode = statSync(join(data, path), { throwIfNoEntry: false })?.mode;
    if (mode === undefined) continue;
    const hash = await copyDatabase(join(data, path), scratch);
    if (before?.hashes.get(path) === hash && share(path)) {
      rmSync(scratch);
    } else {
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      renameSync(scratch, join(copy, path));
      // Read-only from here on, so that nothing that runs later writes into a snapshot by mistake: a file is
      // shared by every snapshot that links to it.
      chmodSync(join(copy, path), mode & 0o555);
    }
    hashes.set(path, hash);
  }

  for (const path of listed.filter((p) => kindOf(p) === "file")) {
    const here = seenOf(join(data, path));
    const hash = before?.hashes.get(path);
    if (here !== undefined && hash !== undefined && held(path, here) && share(path)) {
      hashes.set(path, hash);
      seen[path] = here;
      continue;
    }
    const mode = statSync(join(data, path), { throwIfNoEntry: false })?.mode;
    const copied = copyStill(data, copy, path);
    // Gone since it was listed: the host removed it, and the snapshot is of the data without it.
    if (copied === undefined || mode === undefined) continue;
    hashes.set(path, copied.hash);
    seen[path] = copied.seen;
    chmodSync(join(copy, path), mode & 0o555);
  }

  writeManifest(join(partial, MANIFEST), new Map([...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
  writeFileSync(join(partial, SEEN), JSON.stringify(seen));
  // A snapshot counts once it has its name; until then nothing reads it.
  renameSync(partial, join(root, name));
  // A file the removed snapshot shared with a later one stays: it goes when the last snapshot holding it does.
  for (const old of expired(snapshots(root), KEEP)) rmSync(join(root, old), { recursive: true });
}

/**
 * Makes a snapshot of the data directory under the backup root, and writes what happened to the root's status file
 * whether it worked or not. Resolves with what it wrote. `free` says how many bytes the disk of a directory has left.
 */
export async function backup(
  data: string,
  root: string,
  now: Date = new Date(),
  free: (dir: string) => number = freeBytes,
): Promise<BackupStatus> {
  data = resolve(data);
  root = resolve(root);
  // Checked before anything is made: a root inside the data would be written into the data and copied into itself.
  if (`${root}${sep}`.startsWith(`${data}${sep}`)) throw new Error(`the backup root ${root} may not be inside the data directory ${data}`);
  if (`${data}${sep}`.startsWith(`${root}${sep}`)) throw new Error(`the data directory ${data} may not be inside the backup root ${root}`);
  mkdirSync(root, { recursive: true });
  let error: string | null = null;
  try {
    // What a run that was killed left: never a snapshot, and in the way of a run named the same.
    clearPartial(root);
    await snapshot(data, root, now, free);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    clearPartial(root);
  }
  const kept = snapshots(root);
  const newest = kept.at(-1) ?? null;
  const status: BackupStatus = {
    at: new Date().toISOString(),
    ok: error === null,
    error,
    snapshot: newest,
    snapshotAt: newest === null ? null : (timeOf(newest)?.toISOString() ?? null),
    kept: kept.length,
  };
  // Written beside and renamed, so that a reader never sees half of it.
  writeFileSync(join(root, `${STATUS_FILE}.tmp`), `${JSON.stringify(status, null, 2)}\n`);
  // Whatever the umask of the account that runs it: the status is for another account to read (the deploy's summary).
  chmodSync(join(root, `${STATUS_FILE}.tmp`), 0o644);
  renameSync(join(root, `${STATUS_FILE}.tmp`), join(root, STATUS_FILE));
  return status;
}

/**
 * Throws unless the snapshot is what its manifest lists. With `data`, also unless the data directory still says what
 * the snapshot says: the same files with the same content, and the same rows in each database.
 */
export function verify(snapshotDir: string, data?: string): void {
  const copy = join(resolve(snapshotDir), "data");
  const manifest = readManifest(join(resolve(snapshotDir), MANIFEST));
  checkAgainst(manifest, copy);
  if (data === undefined) return;
  const there = filesUnder(resolve(data)).filter((path) => kindOf(path) !== "skipped");
  const added = there.filter((path) => !manifest.has(path));
  if (added.length > 0) throw new Error(`${data} has files the snapshot does not: ${added.slice(0, 5).join(", ")}`);
  for (const [path, hash] of manifest) {
    const file = join(resolve(data), path);
    if (seenOf(file) === undefined) throw new Error(`${data} no longer has ${path}`);
    if (kindOf(path) !== "database") {
      if (hashFile(file) !== hash) throw new Error(`${file} has changed since the snapshot`);
      continue;
    }
    const live = new DatabaseSync(file, { readOnly: true, timeout: 10_000 });
    const kept = openCopy(join(copy, path));
    try {
      if (contentOf(live) !== contentOf(kept)) throw new Error(`${file} has rows the snapshot does not, or lacks some`);
    } finally {
      live.close();
      kept.close();
    }
  }
}

/** Copies a snapshot into an empty directory, checked before and after. Throws when the snapshot is damaged or the directory is not empty. */
export function restore(snapshotDir: string, target: string): void {
  const from = join(resolve(snapshotDir), "data");
  const manifest = readManifest(join(resolve(snapshotDir), MANIFEST));
  checkAgainst(manifest, from);
  mkdirSync(target, { recursive: true });
  if (readdirSync(target).length > 0) throw new Error(`${target} is not empty; a restore goes into an empty directory only`);
  for (const path of manifest.keys()) {
    copyInto(from, target, path);
    // The snapshot's files are read-only; the restored ones are for use, so their owner may write them again.
    chmodSync(join(target, path), (statSync(join(from, path)).mode & 0o777) | 0o200);
  }
  checkAgainst(manifest, target);
}

/**
 * A working copy of data a host is running on, for another host to start on (the smoke check of a release): each
 * database through SQLite's backup, the catalog first; each file under blobs/ linked to the same file, since a blob is
 * never written in place (packages/host/src/blobs.ts: written aside and renamed in, or removed); any other file
 * copied, since a host may write it in place. `target` must be empty or absent. Returns what it did, for the log.
 */
export async function copyData(data: string, target: string): Promise<{ databases: number; linked: number; copied: number }> {
  data = resolve(data);
  target = resolve(target);
  if (!statSync(data, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`there is no data directory ${data}`);
  if (`${target}${sep}`.startsWith(`${data}${sep}`) || `${data}${sep}`.startsWith(`${target}${sep}`))
    throw new Error(`${target} and ${data} may not be inside one another`);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  if (readdirSync(target).length > 0) throw new Error(`${target} is not empty; a copy goes into an empty directory only`);
  const listed = filesUnder(data);
  const done = { databases: 0, linked: 0, copied: 0 };
  for (const path of catalogFirst(listed.filter((p) => kindOf(p) === "database"))) {
    if (seenOf(join(data, path)) === undefined) continue;
    mkdirSync(dirname(join(target, path)), { recursive: true });
    await takeDatabase(join(data, path), join(target, path));
    done.databases++;
  }
  for (const path of listed.filter((p) => kindOf(p) === "file")) {
    const from = join(data, path);
    const to = join(target, path);
    mkdirSync(dirname(to), { recursive: true });
    if (path.startsWith("blobs/")) {
      try {
        linkSync(from, to);
        done.linked++;
        continue;
      } catch (err) {
        // Gone since it was listed: the host removed it. On another disk: copied below.
        if (err instanceof Error && "code" in err && err.code === "ENOENT") continue;
      }
    }
    if (copyStill(data, target, path) !== undefined) done.copied++;
  }
  return done;
}

/** What <backup root>/pushed.json says after every push. */
export interface PushStatus {
  /** When the push ended, ISO 8601 in UTC. */
  readonly at: string;
  /** Where the snapshots went; null when no destination is set (they stay on this machine only). */
  readonly to: string | null;
  readonly ok: boolean;
  readonly error: string | null;
}

/** An rsync destination as the values file may give it: [user@]host:path, with nothing a shell or rsync reads as more. */
export const DESTINATION = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+:[A-Za-z0-9._/~+-]*$/;

/**
 * Mirrors the snapshots under a backup root to another machine with rsync over SSH, links between snapshots kept
 * as links, so the other side holds the same week in about the same room. With no destination, nothing is sent: the
 * snapshots stay on this machine only. The account that runs it needs SSH access to the destination, its host key
 * already known (the unit cannot answer a question).
 */
export function push(
  root: string,
  to: string | undefined,
  run: (args: string[]) => { status: number | null; stderr: string } = rsync,
): PushStatus {
  root = resolve(root);
  let status: PushStatus;
  if (to === undefined || to === "") {
    status = { at: new Date().toISOString(), to: null, ok: true, error: null };
  } else if (!DESTINATION.test(to)) {
    status = { at: new Date().toISOString(), to, ok: false, error: `${to} is not an rsync destination [user@]host:path` };
  } else {
    const done = run(["-aH", "--delete", "--delay-updates", "--exclude=.partial-*", "-e", "ssh -o BatchMode=yes", `${root}/`, to]);
    const error =
      done.status === 0 ? null : `rsync ended with ${done.status ?? "a signal"}: ${done.stderr.trim().split("\n").slice(-3).join(" ")}`;
    status = { at: new Date().toISOString(), to, ok: error === null, error };
  }
  writeFileSync(join(root, "pushed.json.tmp"), `${JSON.stringify(status, null, 2)}\n`);
  renameSync(join(root, "pushed.json.tmp"), join(root, "pushed.json"));
  return status;
}

function rsync(args: string[]): { status: number | null; stderr: string } {
  const done = spawnSync("rsync", args, { encoding: "utf8", stdio: ["ignore", "inherit", "pipe"] });
  if (done.error) return { status: null, stderr: done.error.message };
  return { status: done.status, stderr: done.stderr };
}

/** Removes what an interrupted run left behind. Runs do not overlap: the timer's unit runs one at a time. */
function clearPartial(root: string): void {
  for (const name of readdirSync(root)) {
    if (name.startsWith(".partial-")) rmSync(join(root, name), { recursive: true, force: true });
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, first, second, ...rest] = argv;
  if (command === "run" && first !== undefined && second !== undefined && rest.length === 0) {
    const status = await backup(first, second);
    if (!status.ok) {
      console.error(`data-backup: no snapshot made: ${status.error}`);
      return 1;
    }
    console.log(`data-backup: snapshot made; ${status.kept} kept under ${resolve(second)}`);
    console.log(join(resolve(second), status.snapshot ?? ""));
    return 0;
  }
  if (command === "verify" && first !== undefined && rest.length === 0) {
    verify(first, second);
    console.log(`data-backup: ${first} is what its manifest lists${second === undefined ? "" : `, and ${second} still says the same`}`);
    return 0;
  }
  if (command === "restore" && first !== undefined && second !== undefined && rest.length === 0) {
    restore(first, second);
    console.log(`data-backup: ${first} restored into ${second} and checked there`);
    return 0;
  }
  if (command === "copy" && first !== undefined && second !== undefined && rest.length === 0) {
    const done = await copyData(first, second);
    console.log(
      `data-backup: ${first} copied into ${second}: ${done.databases} databases, ${done.linked} files linked, ${done.copied} copied`,
    );
    return 0;
  }
  if (command === "push" && first !== undefined && rest.length === 0) {
    const status = push(first, second);
    if (!status.ok) {
      console.error(`data-backup: not pushed: ${status.error}`);
      return 1;
    }
    console.log(
      status.to === null
        ? "data-backup: no destination set; the snapshots stay on this machine only"
        : `data-backup: pushed to ${status.to}`,
    );
    return 0;
  }
  console.error(
    "usage: data-backup.ts run <data directory> <backup root>\n" +
      "       data-backup.ts verify <snapshot> [<data directory>]\n" +
      "       data-backup.ts restore <snapshot> <empty directory>\n" +
      "       data-backup.ts copy <data directory> <empty directory>\n" +
      "       data-backup.ts push <backup root> [<[user@]host:path>]",
  );
  return 2;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`data-backup: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}
