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

export const STATUS_FILE = "last.json";
export const KEEP = 7;

export interface BackupStatus {
  readonly at: string;
  readonly ok: boolean;
  readonly error: string | null;
  readonly snapshot: string | null;
  readonly snapshotAt: string | null;
  readonly kept: number;
}

const MANIFEST = "MANIFEST.sha256";
const SEEN = "SOURCE.json";
const SNAPSHOT_NAME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

interface Seen {
  readonly size: number;
  readonly mtimeMs: number;
}

function unchanged(now: Seen, before: Seen | undefined): boolean {
  return before !== undefined && before.size === now.size && before.mtimeMs === now.mtimeMs;
}

function kindOf(path: string, migrated = false): "database" | "file" | "skipped" {
  if (migrated && (path === "catalog.sqlite" || path.startsWith("actors/"))) return "skipped";
  if (path.endsWith(".owner.sqlite") || /\.sqlite-(wal|shm|journal)$/.test(path) || path.startsWith("blobs/tmp/")) return "skipped";
  if (path.endsWith(".sqlite")) return "database";
  if (path.startsWith("social/") && !/^social\/[^/]+\/queue\.json(?:\.bak)?$/.test(path)) return "skipped";
  return "file";
}

function hasMigratedHostDb(data: string): boolean {
  const file = join(data, "host.sqlite");
  if (seenOf(file) === undefined) return false;
  try {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 10_000 });
    try {
      const row = db.prepare("select v from meta where k = ?").get("actors_migrated");
      return row?.v === "yes";
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

function isReadOnlyBlob(path: string, file: string): boolean {
  if (!path.startsWith("blobs/")) return false;
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() === true && (stat.mode & 0o222) === 0;
}

function linkDirectBlob(fromRoot: string, toRoot: string, path: string): { hash: string; seen: Seen } | undefined {
  const source = join(fromRoot, path);
  const seen = seenOf(source);
  if (seen === undefined || !isReadOnlyBlob(path, source)) return undefined;
  const target = join(toRoot, path);
  mkdirSync(dirname(target), { recursive: true });
  rmSync(target, { force: true });
  try {
    linkSync(source, target);
  } catch (err) {
    if (err instanceof Error && "code" in err && (err.code === "EXDEV" || err.code === "EPERM" || err.code === "EACCES")) {
      return undefined;
    }
    throw err;
  }
  return { hash: hashFile(target), seen };
}

export function catalogFirst(paths: readonly string[]): string[] {
  const rank = (path: string): number => (path === "host.sqlite" || path === "catalog.sqlite" ? 0 : 1);
  return [...paths].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

export function expired(names: readonly string[], keep: number): string[] {
  const oldestFirst = [...names].sort();
  return oldestFirst.slice(0, Math.max(0, oldestFirst.length - keep));
}

export function roomFor(need: number, free: number): boolean {
  return free > need + need / 10;
}

function freeBytes(dir: string): number {
  const disk = statfsSync(dir);
  return disk.bavail * disk.bsize;
}

function nameOf(at: Date): string {
  return `${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

function timeOf(name: string): Date | undefined {
  const m = SNAPSHOT_NAME.exec(name);
  if (!m) return undefined;
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

function snapshots(root: string): string[] {
  return readdirSync(root)
    .filter((name) => timeOf(name) !== undefined)
    .sort();
}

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

function copyFileInto(fromRoot: string, toRoot: string, path: string): string {
  const to = join(toRoot, path);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(join(fromRoot, path), to);
  return to;
}

function writeManifest(file: string, hashes: ReadonlyMap<string, string>): void {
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

function copyStill(fromRoot: string, toRoot: string, path: string): { hash: string; seen: Seen } | undefined;
function copyStill(fromRoot: string, toRoot: string, path: string, withHash: false): { seen: Seen } | undefined;
function copyStill(fromRoot: string, toRoot: string, path: string, withHash = true): { hash?: string; seen: Seen } | undefined {
  for (let attempt = 0; attempt < 5; attempt++) {
    const seen = seenOf(join(fromRoot, path));
    if (seen === undefined) return undefined;
    rmSync(join(toRoot, path), { force: true });
    let to: string;
    try {
      to = copyFileInto(fromRoot, toRoot, path);
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "ENOENT" && seenOf(join(fromRoot, path)) === undefined) return undefined;
      throw err;
    }
    if (unchanged(seen, seenOf(join(fromRoot, path)))) return withHash ? { hash: hashFile(to), seen } : { seen };
  }
  throw new Error(`${path} kept changing while it was copied`);
}

function openCopy(file: string): DatabaseSync {
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}

const EVERY_PAGE_IN_ONE_STEP = 0x7fffffff;
const SQLITE_OK = 0;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const BACKUP_BUSY_TIMEOUT_MS = 3_000;
const BACKUP_MAX_ATTEMPTS = 4;
const BACKUP_RETRY_DELAY_MS = 100;

export interface TakeDatabaseOptions {
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
}

function isBusyBackupError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = "errcode" in err && typeof err.errcode === "number" ? err.errcode & 0xff : undefined;
  if (code === SQLITE_BUSY || code === SQLITE_LOCKED) return true;
  if (code === SQLITE_OK && err.message === "not an error") return true;
  return /database (?:table )?is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(err.message);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

export async function takeDatabase(from: string, to: string, options: TakeDatabaseOptions = {}): Promise<void> {
  const timeout = options.timeoutMs ?? BACKUP_BUSY_TIMEOUT_MS;
  const maxAttempts = Math.max(1, options.maxAttempts ?? BACKUP_MAX_ATTEMPTS);
  const retryDelayMs = options.retryDelayMs ?? BACKUP_RETRY_DELAY_MS;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const source = new DatabaseSync(from, { readOnly: true, timeout });
      try {
        await sqliteBackup(source, to, { rate: EVERY_PAGE_IN_ONE_STEP });
        return;
      } finally {
        source.close();
      }
    } catch (err) {
      lastError = err;
      if (attempt + 1 < maxAttempts && isBusyBackupError(err)) {
        await sleep(retryDelayMs * 2 ** attempt);
        continue;
      }
      break;
    }
  }
  const detail =
    lastError instanceof Error && lastError.message === "not an error"
      ? "database is busy or exclusively locked (SQLITE_BUSY)"
      : lastError instanceof Error
        ? lastError.message
        : String(lastError);
  throw new Error(`${from} could not be taken with SQLite's backup: ${detail}`);
}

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

function contentOf(db: DatabaseSync): string {
  const all = createHash("sha256");
  const tables = db.prepare("select name, sql from sqlite_schema where type = 'table' and name not like 'sqlite_%' order by name").all();
  for (const table of tables) {
    all.update(`${String(table.name)}\n${String(table.sql)}\n`);
    const rows = db.prepare(`select * from "${String(table.name).replaceAll('"', '""')}"`);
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
    all.update(digests.sort().join("\n"));
  }
  return all.digest("hex");
}

interface Earlier {
  readonly data: string;
  readonly hashes: ReadonlyMap<string, string>;
  readonly seen: Readonly<Record<string, Seen>>;
}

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

async function snapshot(data: string, root: string, now: Date, free: (dir: string) => number): Promise<void> {
  if (!statSync(data, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`there is no data directory ${data}`);
  const name = nameOf(now);
  if (statSync(join(root, name), { throwIfNoEntry: false }) !== undefined) throw new Error(`${join(root, name)} exists already`);
  const partial = join(root, `.partial-${name}`);
  const copy = join(partial, "data");
  const scratch = join(partial, "scratch.sqlite");
  const before = earlier(root);
  const held = (path: string, here: Seen): boolean =>
    before?.hashes.has(path) === true &&
    unchanged(here, before.seen[path]) &&
    (path.startsWith("blobs/") || before.hashes.get(path) === hashFile(join(data, path)));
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
  const migrated = hasMigratedHostDb(data);
  const sameDevice = statSync(data).dev === statSync(root).dev;
  const listed = filesUnder(data);

  let need = 0;
  for (const path of listed) {
    const here = seenOf(join(data, path));
    if (here === undefined) continue;
    const kind = kindOf(path, migrated);
    if (kind === "database") need += here.size + (seenOf(join(data, `${path}-wal`))?.size ?? 0);
    else if (kind === "file" && !held(path, here) && !(sameDevice && isReadOnlyBlob(path, join(data, path)))) need += here.size;
  }
  const room = free(root);
  const mib = (bytes: number): string => (bytes / (1 << 20)).toFixed(1);
  if (!roomFor(need, room)) {
    throw new Error(`${root} has ${mib(room)} MiB free; this snapshot copies up to ${mib(need)} MiB and needs a tenth to spare`);
  }

  mkdirSync(partial, { mode: 0o700 });
  mkdirSync(copy);
  const hashes = new Map<string, string>();
  const seen: Record<string, Seen> = {};

  for (const path of catalogFirst(listed.filter((p) => kindOf(p, migrated) === "database"))) {
    const mode = statSync(join(data, path), { throwIfNoEntry: false })?.mode;
    if (mode === undefined) continue;
    const hash = await copyDatabase(join(data, path), scratch);
    if (before?.hashes.get(path) === hash && share(path)) {
      rmSync(scratch);
    } else {
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      renameSync(scratch, join(copy, path));
      chmodSync(join(copy, path), mode & 0o555);
    }
    hashes.set(path, hash);
  }

  for (const path of listed.filter((p) => kindOf(p, migrated) === "file")) {
    const here = seenOf(join(data, path));
    const hash = before?.hashes.get(path);
    if (here !== undefined && hash !== undefined && held(path, here) && share(path)) {
      hashes.set(path, hash);
      seen[path] = here;
      continue;
    }
    const linked = linkDirectBlob(data, copy, path);
    if (linked !== undefined) {
      hashes.set(path, linked.hash);
      seen[path] = linked.seen;
      continue;
    }
    const mode = statSync(join(data, path), { throwIfNoEntry: false })?.mode;
    const copied = copyStill(data, copy, path);
    if (copied === undefined || mode === undefined) continue;
    hashes.set(path, copied.hash);
    seen[path] = copied.seen;
    chmodSync(join(copy, path), mode & 0o555);
  }

  writeManifest(join(partial, MANIFEST), new Map([...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
  writeFileSync(join(partial, SEEN), JSON.stringify(seen));
  renameSync(partial, join(root, name));
  for (const old of expired(snapshots(root), KEEP)) rmSync(join(root, old), { recursive: true });
}

export async function backup(
  data: string,
  root: string,
  now: Date = new Date(),
  free: (dir: string) => number = freeBytes,
): Promise<BackupStatus> {
  data = resolve(data);
  root = resolve(root);
  if (`${root}${sep}`.startsWith(`${data}${sep}`)) throw new Error(`the backup root ${root} may not be inside the data directory ${data}`);
  if (`${data}${sep}`.startsWith(`${root}${sep}`)) throw new Error(`the data directory ${data} may not be inside the backup root ${root}`);
  mkdirSync(root, { recursive: true });
  let error: string | null = null;
  try {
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
  writeFileSync(join(root, `${STATUS_FILE}.tmp`), `${JSON.stringify(status, null, 2)}\n`);
  chmodSync(join(root, `${STATUS_FILE}.tmp`), 0o644);
  renameSync(join(root, `${STATUS_FILE}.tmp`), join(root, STATUS_FILE));
  return status;
}

export function verify(snapshotDir: string, data?: string): void {
  const copy = join(resolve(snapshotDir), "data");
  const manifest = readManifest(join(resolve(snapshotDir), MANIFEST));
  checkAgainst(manifest, copy);
  if (data === undefined) return;
  const migrated = hasMigratedHostDb(resolve(data));
  const there = filesUnder(resolve(data)).filter((path) => kindOf(path, migrated) !== "skipped");
  const added = there.filter((path) => !manifest.has(path));
  if (added.length > 0) throw new Error(`${data} has files the snapshot does not: ${added.slice(0, 5).join(", ")}`);
  for (const [path, hash] of manifest) {
    const file = join(resolve(data), path);
    if (seenOf(file) === undefined) throw new Error(`${data} no longer has ${path}`);
    if (kindOf(path, migrated) !== "database") {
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

export function restore(snapshotDir: string, target: string): void {
  const from = join(resolve(snapshotDir), "data");
  const manifest = readManifest(join(resolve(snapshotDir), MANIFEST));
  checkAgainst(manifest, from);
  mkdirSync(target, { recursive: true });
  if (readdirSync(target).length > 0) throw new Error(`${target} is not empty; a restore goes into an empty directory only`);
  for (const path of manifest.keys()) {
    copyFileInto(from, target, path);
    chmodSync(join(target, path), (statSync(join(from, path)).mode & 0o777) | 0o200);
  }
  checkAgainst(manifest, target);
}

export async function copyData(data: string, target: string): Promise<{ databases: number; linked: number; copied: number }> {
  data = resolve(data);
  target = resolve(target);
  if (!statSync(data, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`there is no data directory ${data}`);
  if (`${target}${sep}`.startsWith(`${data}${sep}`) || `${data}${sep}`.startsWith(`${target}${sep}`))
    throw new Error(`${target} and ${data} may not be inside one another`);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  if (readdirSync(target).length > 0) throw new Error(`${target} is not empty; a copy goes into an empty directory only`);
  const migrated = hasMigratedHostDb(data);
  const listed = filesUnder(data);
  const done = { databases: 0, linked: 0, copied: 0 };
  for (const path of catalogFirst(listed.filter((p) => kindOf(p, migrated) === "database"))) {
    if (seenOf(join(data, path)) === undefined) continue;
    mkdirSync(dirname(join(target, path)), { recursive: true });
    const to = join(target, path);
    closeSync(openSync(to, "wx", 0o600));
    await takeDatabase(join(data, path), to);
    done.databases++;
  }
  for (const path of listed.filter((p) => kindOf(p, migrated) === "file")) {
    const from = join(data, path);
    const to = join(target, path);
    mkdirSync(dirname(to), { recursive: true });
    if (path.startsWith("blobs/")) {
      try {
        linkSync(from, to);
        done.linked++;
        continue;
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "ENOENT") continue;
      }
    }
    if (copyStill(data, target, path, false) !== undefined) done.copied++;
  }
  return done;
}

export interface PushStatus {
  readonly at: string;
  readonly to: string | null;
  readonly ok: boolean;
  readonly error: string | null;
}

export const DESTINATION = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+:[A-Za-z0-9._/~+-]*$/;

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
