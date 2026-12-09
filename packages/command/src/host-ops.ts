import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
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
import { parseArgs } from "node:util";
import { type ActionOutcome, type CommandMap, defineCommands, s } from "@pol/app-kit";
import { formatHumanData } from "./format.ts";
import { stringifyJson } from "./json-codec.ts";
import { containsControlChar } from "./shaping.ts";

/** IO hooks and injectable system probes for `pol host` subcommands. */
export interface HostCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly now?: () => Date;
  readonly freeBytes?: (dir: string) => number;
  readonly rsync?: (args: string[]) => { readonly status: number | null; readonly stderr: string };
}

/** Read-only summary of a Pol host data directory and its SQLite store. */
export interface HostStatus {
  readonly dir: string;
  readonly dbExists: boolean;
  readonly cityKeyExists: boolean;
  readonly cityDid?: string;
  readonly tables: readonly string[];
  readonly actors: number;
  readonly records: number;
  readonly blobs: number;
}

/** Persisted status record emitted after a `pol host backup` run. */
export interface HostBackupStatus {
  readonly at: string;
  readonly ok: boolean;
  readonly error: string | null;
  readonly snapshot: string | null;
  readonly snapshotAt: string | null;
  readonly kept: number;
}

/** Persisted status record emitted after a `pol host push` run. */
export interface HostPushStatus {
  readonly at: string;
  readonly to: string | null;
  readonly ok: boolean;
  readonly error: string | null;
}

interface Seen {
  readonly size: number;
  readonly mtimeMs: number;
}

interface EarlierSnapshot {
  readonly data: string;
  readonly hashes: ReadonlyMap<string, string>;
  readonly seen: Readonly<Record<string, Seen>>;
}

const STATUS_FILE = "last.json";
const PUSHED_FILE = "pushed.json";
const MANIFEST_FILE = "MANIFEST.sha256";
const SEEN_FILE = "SOURCE.json";
const KEEP_SNAPSHOTS = 7;
const EVERY_PAGE_IN_ONE_STEP = 0x7fffffff;
const SNAPSHOT_NAME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const RSYNC_DESTINATION = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+:[A-Za-z0-9._/~+-]*$/;

const DEFAULT_IO: HostCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

const HOST_USAGE = `Usage:
  pol host status --dir <data-dir> [--json]
  pol host backup --dir <data-dir> --out <backup-root> [--dry-run] [--json]
  pol host verify --snapshot <snapshot-dir> [--dir <data-dir>] [--json]
  pol host restore --snapshot <snapshot-dir> --out <target-dir> [--dry-run] [--json]
  pol host copy --dir <data-dir> --out <target-dir> [--dry-run] [--json]
  pol host push --dir <backup-root> [--to <[user@]host:path>] [--dry-run] [--json]

Inspect, back up, verify, restore, copy, and sync Pol host data directories.`;

const HOST_SUB_USAGE = {
  status: `Usage: pol host status --dir <data-dir> [--json]

Inspect host.sqlite, city.json (DID only, never secrets), and blob counts read-only.`,
  backup: `Usage: pol host backup --dir <data-dir> --out <backup-root> [--dry-run] [--json]

Create an online SQLite and hardlinked blob snapshot with MANIFEST.sha256 and last.json.`,
  verify: `Usage: pol host verify --snapshot <snapshot-dir> [--dir <data-dir>] [--json]

Verify a snapshot against MANIFEST.sha256 and optionally compare live data contents.`,
  restore: `Usage: pol host restore --snapshot <snapshot-dir> --out <target-dir> [--dry-run] [--json]

Verify MANIFEST.sha256 and restore a snapshot into an empty target directory.`,
  copy: `Usage: pol host copy --dir <data-dir> --out <target-dir> [--dry-run] [--json]

Create a working copy of a live host data directory with online SQLite backup and linked blobs.`,
  push: `Usage: pol host push --dir <backup-root> [--to <[user@]host:path>] [--dry-run] [--json]

Sync host backup snapshots to a remote rsync destination and record pushed.json.`,
} as const;

type HostSubcommand = keyof typeof HOST_SUB_USAGE;

function isHostSubcommand(value: string): value is HostSubcommand {
  return Object.hasOwn(HOST_SUB_USAGE, value);
}

function emitError(code: string, messageKey: string, nextStep: string, jsonMode: boolean, io: HostCliIo, exitCode: number): number {
  if (jsonMode) {
    io.stdout(
      stringifyJson({
        ok: false,
        error: {
          code,
          retryable: false,
          messageKey,
          nextStep,
        },
      }),
    );
  } else {
    io.stderr(`pol host: ${messageKey}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return exitCode;
}

function readPublicCityDid(cityKeyPath: string): string | undefined {
  const st = lstatSync(cityKeyPath, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(cityKeyPath, "utf8")) as { did?: unknown };
    return typeof parsed.did === "string" && parsed.did.trim() !== "" ? parsed.did.trim() : undefined;
  } catch {
    return undefined;
  }
}

function countBlobs(blobsDir: string): number {
  const rootStat = lstatSync(blobsDir, { throwIfNoEntry: false });
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(blobsDir)) {
    if (entry === "tmp") continue;
    const full = join(blobsDir, entry);
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) continue;
    if (st.isFile()) {
      total += 1;
      continue;
    }
    if (st.isDirectory()) {
      for (const child of readdirSync(full)) {
        const childStat = lstatSync(join(full, child), { throwIfNoEntry: false });
        if (childStat && !childStat.isSymbolicLink() && childStat.isFile()) {
          total += 1;
        }
      }
    }
  }
  return total;
}

function safeScalarCount(db: DatabaseSync, sql: string): number {
  try {
    const row = db.prepare(sql).get() as { n?: unknown } | undefined;
    const num = Number(row?.n ?? 0);
    return Number.isFinite(num) ? num : 0;
  } catch {
    return 0;
  }
}

function tableHasColumn(db: DatabaseSync, table: string, column: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as { name?: unknown }[];
    return rows.some((row) => row.name === column);
  } catch {
    return false;
  }
}

/** Inspects a Pol host data directory read-only and returns database/blob counts. */
export function inspectHostDataDir(rawDir: string): HostStatus {
  const dir = resolve(rawDir);
  const dbPath = join(dir, "host.sqlite");
  const cityKeyPath = join(dir, "city.json");
  const dbExists = existsSync(dbPath);
  const cityKeyExists = existsSync(cityKeyPath);
  const cityDid = cityKeyExists ? readPublicCityDid(cityKeyPath) : undefined;
  const blobs = countBlobs(join(dir, "blobs"));

  let tables: string[] = [];
  let actors = 0;
  let records = 0;

  if (dbExists) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {
        name?: unknown;
      }[];
      tables = rows.map((row) => String(row.name ?? "")).filter((name) => name !== "");
      const tableSet = new Set(tables);

      if (tableSet.has("heads")) {
        records = safeScalarCount(db, 'SELECT COUNT(*) AS n FROM "heads"');
        if (tableHasColumn(db, "heads", "by_did")) {
          actors = safeScalarCount(db, 'SELECT COUNT(DISTINCT by_did) AS n FROM "heads"');
        }
      } else if (tableSet.has("records")) {
        records = safeScalarCount(db, 'SELECT COUNT(*) AS n FROM "records"');
        if (tableHasColumn(db, "records", "by_did")) {
          actors = safeScalarCount(db, 'SELECT COUNT(DISTINCT by_did) AS n FROM "records"');
        }
      }

      if (actors === 0 && tableSet.has("actors")) {
        actors = safeScalarCount(db, 'SELECT COUNT(*) AS n FROM "actors"');
      }
    } finally {
      db.close();
    }
  }

  return {
    dir,
    dbExists,
    cityKeyExists,
    ...(cityDid !== undefined ? { cityDid } : {}),
    tables,
    actors,
    records,
    blobs,
  };
}

function unchanged(now: Seen, before: Seen | undefined): boolean {
  return before !== undefined && before.size === now.size && before.mtimeMs === now.mtimeMs;
}

function seenOf(file: string): Seen | undefined {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : undefined;
}

function kindOf(path: string, migrated = false): "database" | "file" | "skipped" {
  if (migrated && (path === "catalog.sqlite" || path.startsWith("actors/"))) return "skipped";
  if (path.endsWith(".sqlite")) return "database";
  if (/\.sqlite-(wal|shm|journal)$/.test(path) || path.startsWith("blobs/tmp/")) return "skipped";
  if (path.startsWith("social/") && !/^social\/[^/]+\/queue\.json(?:\.bak)?$/.test(path)) return "skipped";
  return "file";
}

function hasMigratedHostDb(data: string): boolean {
  const file = join(data, "host.sqlite");
  if (seenOf(file) === undefined) return false;
  try {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 10_000 });
    try {
      const row = db.prepare("select v from meta where k = ?").get("actors_migrated") as { v?: unknown } | undefined;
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

function catalogFirst(paths: readonly string[]): string[] {
  const rank = (path: string): number => (path === "host.sqlite" || path === "catalog.sqlite" ? 0 : 1);
  return [...paths].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

function expiredSnapshots(names: readonly string[], keep: number): string[] {
  const oldestFirst = [...names].sort();
  return oldestFirst.slice(0, Math.max(0, oldestFirst.length - keep));
}

function roomFor(need: number, free: number): boolean {
  return free > need + need / 10;
}

function defaultFreeBytes(dir: string): number {
  const disk = statfsSync(dir);
  return disk.bavail * disk.bsize;
}

function existingAncestor(target: string): string {
  let current = resolve(target);
  for (;;) {
    if (statSync(current, { throwIfNoEntry: false })?.isDirectory()) return current;
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

function snapshotNameOf(at: Date): string {
  return `${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

function snapshotTimeOf(name: string): Date | undefined {
  const m = SNAPSHOT_NAME.exec(name);
  if (!m?.[1] || !m[2] || !m[3] || !m[4] || !m[5] || !m[6]) return undefined;
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

function listSnapshots(root: string): string[] {
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(root)
    .filter((name) => snapshotTimeOf(name) !== undefined)
    .sort();
}

function filesUnder(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) out.push(...filesUnder(join(dir, entry.name), `${path}/`));
    else if (entry.isFile()) out.push(path);
    else throw new Error(`${join(dir, entry.name)} is neither a file nor a directory.`);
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

function linkDirectBlob(fromRoot: string, toRoot: string, path: string): { readonly hash: string; readonly seen: Seen } | undefined {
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

function writeManifest(file: string, hashes: ReadonlyMap<string, string>): void {
  const broken = [...hashes.keys()].find((path) => path.includes("\n"));
  if (broken !== undefined) throw new Error(`File path contains a newline and cannot be recorded in manifest: ${JSON.stringify(broken)}`);
  const lines = [...hashes].map(([path, hash]) => `${hash}  ./${path}\n`);
  writeFileSync(file, lines.join(""));
}

function readManifest(file: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line === "") continue;
    const m = /^([0-9a-f]{64}) {2}\.\/(.+)$/.exec(line);
    if (!m?.[1] || !m[2]) throw new Error(`${file} contains an invalid manifest line: ${line}`);
    out.set(m[2], m[1]);
  }
  return out;
}

function checkAgainst(manifest: ReadonlyMap<string, string>, dir: string): void {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Snapshot data directory is missing: ${dir}`);
  }
  const found = filesUnder(dir);
  const extra = found.filter((path) => !manifest.has(path));
  if (extra.length > 0) {
    throw new Error(`${dir} contains unexpected files not in manifest: ${extra.slice(0, 5).join(", ")}`);
  }
  for (const [path, hash] of manifest) {
    const full = join(dir, path);
    if (statSync(full, { throwIfNoEntry: false }) === undefined) {
      throw new Error(`${dir} is missing ${path}`);
    }
    if (hashFile(full) !== hash) {
      throw new Error(`${full} failed SHA-256 verification against ${MANIFEST_FILE}`);
    }
  }
}

function copyStill(fromRoot: string, toRoot: string, path: string): { readonly hash: string; readonly seen: Seen } | undefined {
  for (let attempt = 0; attempt < 5; attempt++) {
    const seen = seenOf(join(fromRoot, path));
    if (seen === undefined) return undefined;
    rmSync(join(toRoot, path), { force: true });
    let hash: string;
    try {
      hash = copyInto(fromRoot, toRoot, path);
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "ENOENT" && seenOf(join(fromRoot, path)) === undefined) {
        return undefined;
      }
      throw err;
    }
    if (unchanged(seen, seenOf(join(fromRoot, path)))) return { hash, seen };
  }
  throw new Error(`${path} kept changing while being copied.`);
}

function openImmutableCopy(file: string): DatabaseSync {
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}

async function takeDatabase(from: string, to: string): Promise<void> {
  try {
    const source = new DatabaseSync(from, { readOnly: true, timeout: 10_000 });
    try {
      await sqliteBackup(source, to, { rate: EVERY_PAGE_IN_ONE_STEP });
    } finally {
      source.close();
    }
  } catch (err) {
    throw new Error(`${from} could not be backed up with SQLite online backup: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function copyDatabase(from: string, to: string): Promise<string> {
  await takeDatabase(from, to);
  const copy = openImmutableCopy(to);
  try {
    const row = copy.prepare("pragma integrity_check").get() as { integrity_check?: unknown } | undefined;
    if (row?.integrity_check !== "ok") {
      throw new Error(`SQLite integrity check failed for ${from}: ${String(row?.integrity_check)}`);
    }
  } finally {
    copy.close();
  }
  return hashFile(to);
}

function databaseContentDigest(db: DatabaseSync): string {
  const all = createHash("sha256");
  const tables = db
    .prepare("select name, sql from sqlite_schema where type = 'table' and name not like 'sqlite_%' order by name")
    .all() as { name?: unknown; sql?: unknown }[];
  for (const table of tables) {
    const tableName = String(table.name ?? "");
    all.update(`${tableName}\n${String(table.sql ?? "")}\n`);
    const rows = db.prepare(`select * from "${tableName.replaceAll('"', '""')}"`);
    rows.setReadBigInts(true);
    const digests: string[] = [];
    for (const row of rows.iterate()) {
      const one = createHash("sha256");
      for (const [column, value] of Object.entries(row as Record<string, unknown>)) {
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

function earlierSnapshot(root: string): EarlierSnapshot | undefined {
  const name = listSnapshots(root).at(-1);
  if (name === undefined) return undefined;
  try {
    return {
      data: join(root, name, "data"),
      hashes: readManifest(join(root, name, MANIFEST_FILE)),
      seen: JSON.parse(readFileSync(join(root, name, SEEN_FILE), "utf8")) as Record<string, Seen>,
    };
  } catch {
    return undefined;
  }
}

function clearPartialSnapshots(root: string): void {
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(root)) {
    if (name.startsWith(".partial-")) {
      rmSync(join(root, name), { recursive: true, force: true });
    }
  }
}

function pathsOverlap(a: string, b: string): boolean {
  return a === b || `${a}${sep}`.startsWith(`${b}${sep}`) || `${b}${sep}`.startsWith(`${a}${sep}`);
}

interface BackupPlan {
  readonly migrated: boolean;
  readonly listed: readonly string[];
  readonly databases: readonly string[];
  readonly files: readonly string[];
  readonly skipped: number;
  readonly needBytes: number;
  readonly freeBytes: number;
  readonly roomOk: boolean;
}

function planSnapshot(data: string, root: string, before: EarlierSnapshot | undefined, free: (dir: string) => number): BackupPlan {
  const held = (path: string, here: Seen): boolean =>
    before?.hashes.has(path) === true &&
    unchanged(here, before.seen[path]) &&
    (path.startsWith("blobs/") || before.hashes.get(path) === hashFile(join(data, path)));

  const migrated = hasMigratedHostDb(data);
  const rootTarget = existingAncestor(root);
  const sameDevice = statSync(data).dev === statSync(rootTarget).dev;
  const listed = filesUnder(data);
  const databases: string[] = [];
  const files: string[] = [];
  let skipped = 0;
  let needBytes = 0;

  for (const path of listed) {
    const here = seenOf(join(data, path));
    if (here === undefined) continue;
    const kind = kindOf(path, migrated);
    if (kind === "database") {
      databases.push(path);
      needBytes += here.size + (seenOf(join(data, `${path}-wal`))?.size ?? 0);
    } else if (kind === "file") {
      files.push(path);
      if (!held(path, here) && !(sameDevice && isReadOnlyBlob(path, join(data, path)))) {
        needBytes += here.size;
      }
    } else {
      skipped += 1;
    }
  }

  const available = free(rootTarget);
  return {
    migrated,
    listed,
    databases: catalogFirst(databases),
    files,
    skipped,
    needBytes,
    freeBytes: available,
    roomOk: roomFor(needBytes, available),
  };
}

async function createSnapshot(data: string, root: string, now: Date, free: (dir: string) => number): Promise<void> {
  const name = snapshotNameOf(now);
  if (statSync(join(root, name), { throwIfNoEntry: false }) !== undefined) {
    throw new Error(`${join(root, name)} already exists.`);
  }
  const before = earlierSnapshot(root);
  const plan = planSnapshot(data, root, before, free);
  const mib = (bytes: number): string => (bytes / (1 << 20)).toFixed(1);
  if (!plan.roomOk) {
    throw new Error(`${root} has ${mib(plan.freeBytes)} MiB free; snapshot requires ${mib(plan.needBytes)} MiB plus 10% headroom.`);
  }

  const held = (path: string, here: Seen): boolean =>
    before?.hashes.has(path) === true &&
    unchanged(here, before.seen[path]) &&
    (path.startsWith("blobs/") || before.hashes.get(path) === hashFile(join(data, path)));

  const partial = join(root, `.partial-${name}`);
  const copy = join(partial, "data");
  const scratch = join(partial, "scratch.sqlite");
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

  mkdirSync(partial, { mode: 0o700 });
  mkdirSync(copy);
  const hashes = new Map<string, string>();
  const seen: Record<string, Seen> = {};

  for (const path of plan.databases) {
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

  for (const path of plan.files) {
    const here = seenOf(join(data, path));
    const prevHash = before?.hashes.get(path);
    if (here !== undefined && prevHash !== undefined && held(path, here) && share(path)) {
      hashes.set(path, prevHash);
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

  writeManifest(join(partial, MANIFEST_FILE), new Map([...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
  writeFileSync(join(partial, SEEN_FILE), JSON.stringify(seen));
  renameSync(partial, join(root, name));
  for (const old of expiredSnapshots(listSnapshots(root), KEEP_SNAPSHOTS)) {
    rmSync(join(root, old), { recursive: true });
  }
}

async function runLiveBackup(data: string, root: string, now: Date, free: (dir: string) => number): Promise<HostBackupStatus> {
  mkdirSync(root, { recursive: true });
  let error: string | null = null;
  try {
    clearPartialSnapshots(root);
    await createSnapshot(data, root, now, free);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    clearPartialSnapshots(root);
  }
  const kept = listSnapshots(root);
  const newest = kept.at(-1) ?? null;
  const status: HostBackupStatus = {
    at: new Date().toISOString(),
    ok: error === null,
    error,
    snapshot: newest,
    snapshotAt: newest === null ? null : (snapshotTimeOf(newest)?.toISOString() ?? null),
    kept: kept.length,
  };
  const tmpStatus = join(root, `${STATUS_FILE}.tmp`);
  writeFileSync(tmpStatus, `${JSON.stringify(status, null, 2)}\n`);
  chmodSync(tmpStatus, 0o644);
  renameSync(tmpStatus, join(root, STATUS_FILE));
  return status;
}

function verifySnapshotDir(snapshotDir: string, dataDir?: string): { readonly filesVerified: number; readonly liveChecked: boolean } {
  const copy = join(snapshotDir, "data");
  const manifestPath = join(snapshotDir, MANIFEST_FILE);
  if (!statSync(manifestPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Snapshot manifest not found: ${manifestPath}`);
  }
  const manifest = readManifest(manifestPath);
  checkAgainst(manifest, copy);

  if (dataDir !== undefined) {
    const migrated = hasMigratedHostDb(dataDir);
    const liveFiles = filesUnder(dataDir).filter((path) => kindOf(path, migrated) !== "skipped");
    const added = liveFiles.filter((path) => !manifest.has(path));
    if (added.length > 0) {
      throw new Error(`${dataDir} has files not present in snapshot: ${added.slice(0, 5).join(", ")}`);
    }
    for (const [path, hash] of manifest) {
      const liveFile = join(dataDir, path);
      if (seenOf(liveFile) === undefined) {
        throw new Error(`${dataDir} is missing ${path}`);
      }
      if (kindOf(path, migrated) !== "database") {
        if (hashFile(liveFile) !== hash) {
          throw new Error(`${liveFile} has changed since the snapshot.`);
        }
        continue;
      }
      const liveDb = new DatabaseSync(liveFile, { readOnly: true, timeout: 10_000 });
      const keptDb = openImmutableCopy(join(copy, path));
      try {
        if (databaseContentDigest(liveDb) !== databaseContentDigest(keptDb)) {
          throw new Error(`${liveFile} database rows differ from snapshot.`);
        }
      } finally {
        liveDb.close();
        keptDb.close();
      }
    }
  }

  return {
    filesVerified: manifest.size,
    liveChecked: dataDir !== undefined,
  };
}

function assertEmptyOrNewTargetDir(targetDir: string): void {
  const st = lstatSync(targetDir, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isDirectory()) {
    throw new Error(`Target path exists and is not a directory: ${targetDir}`);
  }
  if (readdirSync(targetDir).length > 0) {
    throw new Error(`Target directory is not empty: ${targetDir}`);
  }
}

function defaultRsync(args: string[]): { readonly status: number | null; readonly stderr: string } {
  const done = spawnSync("rsync", args, { encoding: "utf8", stdio: ["ignore", "inherit", "pipe"] });
  if (done.error) return { status: null, stderr: done.error.message };
  return { status: done.status, stderr: done.stderr ?? "" };
}

function validatePathOption(
  flagName: string,
  raw: string | undefined,
  usageHint: string,
  jsonMode: boolean,
  io: HostCliIo,
): string | number {
  if (!raw || raw.trim() === "") {
    return emitError("invalid", `${flagName} is required.`, usageHint, jsonMode, io, 2);
  }
  if (containsControlChar(raw)) {
    return emitError("invalid", `${flagName} contains invalid control characters.`, "Pass a valid filesystem path.", jsonMode, io, 2);
  }
  return resolve(raw);
}

function handleStatusSubcommand(rest: readonly string[], jsonHint: boolean, io: HostCliIo): number {
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(HOST_SUB_USAGE.status);
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  const jsonMode = values.json === true || jsonHint;
  if (values.help === true) {
    io.stdout(HOST_SUB_USAGE.status);
    return 0;
  }
  if (positionals.length > 0) {
    return emitError(
      "invalid",
      `Unexpected argument "${positionals[0] ?? ""}".`,
      'Run "pol host status --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }
  const dirOrCode = validatePathOption("--dir <data-dir>", values.dir, 'Run "pol host status --help" for usage.', jsonMode, io);
  if (typeof dirOrCode === "number") return dirOrCode;

  if (!lstatSync(dirOrCode, { throwIfNoEntry: false })?.isDirectory()) {
    return emitError(
      "not_found",
      `Host data directory does not exist: ${dirOrCode}`,
      "Pass an existing Pol host data directory to --dir.",
      jsonMode,
      io,
      1,
    );
  }

  const status = inspectHostDataDir(dirOrCode);
  if (jsonMode) {
    io.stdout(stringifyJson({ ok: true, data: status }));
    return 0;
  }
  io.stdout(formatHumanData(status));
  return 0;
}

async function handleBackupSubcommand(rest: readonly string[], jsonHint: boolean, io: HostCliIo): Promise<number> {
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(HOST_SUB_USAGE.backup);
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  const jsonMode = values.json === true || jsonHint;
  const dryRun = values["dry-run"] === true;
  if (values.help === true) {
    io.stdout(HOST_SUB_USAGE.backup);
    return 0;
  }
  if (positionals.length > 0) {
    return emitError(
      "invalid",
      `Unexpected argument "${positionals[0] ?? ""}".`,
      'Run "pol host backup --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }

  const dataDir = validatePathOption("--dir <data-dir>", values.dir, 'Run "pol host backup --help" for usage.', jsonMode, io);
  if (typeof dataDir === "number") return dataDir;
  const outDir = validatePathOption("--out <backup-root>", values.out, 'Run "pol host backup --help" for usage.', jsonMode, io);
  if (typeof outDir === "number") return outDir;

  if (!lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory()) {
    return emitError(
      "not_found",
      `Host data directory does not exist: ${dataDir}`,
      "Pass an existing Pol host data directory to --dir.",
      jsonMode,
      io,
      1,
    );
  }
  if (pathsOverlap(dataDir, outDir)) {
    return emitError(
      "invalid",
      `Backup root (${outDir}) and data directory (${dataDir}) must not overlap.`,
      "Choose a backup root outside the live data directory.",
      jsonMode,
      io,
      2,
    );
  }

  const freeFn = io.freeBytes ?? defaultFreeBytes;
  if (dryRun) {
    const plan = planSnapshot(dataDir, outDir, earlierSnapshot(outDir), freeFn);
    const payload = {
      dryRun: true,
      dir: dataDir,
      out: outDir,
      databases: plan.databases.length,
      files: plan.files.length,
      skipped: plan.skipped,
      estimatedBytes: plan.needBytes,
      freeBytes: plan.freeBytes,
      roomOk: plan.roomOk,
      existingSnapshots: listSnapshots(outDir).length,
    };
    io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
    return 0;
  }

  const nowDate = io.now ? io.now() : new Date();
  const status = await runLiveBackup(dataDir, outDir, nowDate, freeFn);
  if (!status.ok || status.snapshot === null) {
    return emitError(
      "unavailable",
      status.error ?? "Snapshot creation failed.",
      `Inspect ${join(outDir, STATUS_FILE)} and check SQLite integrity and free disk space.`,
      jsonMode,
      io,
      1,
    );
  }

  const payload = {
    dryRun: false,
    dir: dataDir,
    out: outDir,
    snapshot: status.snapshot,
    snapshotDir: join(outDir, status.snapshot),
    snapshotAt: status.snapshotAt,
    kept: status.kept,
    at: status.at,
  };
  io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
  return 0;
}

function handleVerifySubcommand(rest: readonly string[], jsonHint: boolean, io: HostCliIo): number {
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(HOST_SUB_USAGE.verify);
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      snapshot: { type: "string" },
      dir: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  const jsonMode = values.json === true || jsonHint;
  if (values.help === true) {
    io.stdout(HOST_SUB_USAGE.verify);
    return 0;
  }
  if (positionals.length > 0) {
    return emitError(
      "invalid",
      `Unexpected argument "${positionals[0] ?? ""}".`,
      'Run "pol host verify --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }

  const snapshotDir = validatePathOption(
    "--snapshot <snapshot-dir>",
    values.snapshot,
    'Run "pol host verify --help" for usage.',
    jsonMode,
    io,
  );
  if (typeof snapshotDir === "number") return snapshotDir;
  if (!lstatSync(snapshotDir, { throwIfNoEntry: false })?.isDirectory()) {
    return emitError(
      "not_found",
      `Snapshot directory does not exist: ${snapshotDir}`,
      "Pass an existing snapshot directory (containing MANIFEST.sha256) to --snapshot.",
      jsonMode,
      io,
      1,
    );
  }

  let dataDir: string | undefined;
  if (values.dir !== undefined) {
    const validated = validatePathOption("--dir <data-dir>", values.dir, 'Run "pol host verify --help" for usage.', jsonMode, io);
    if (typeof validated === "number") return validated;
    if (!lstatSync(validated, { throwIfNoEntry: false })?.isDirectory()) {
      return emitError(
        "not_found",
        `Host data directory does not exist: ${validated}`,
        "Pass an existing Pol host data directory to --dir.",
        jsonMode,
        io,
        1,
      );
    }
    dataDir = validated;
  }

  try {
    const verified = verifySnapshotDir(snapshotDir, dataDir);
    const payload = {
      snapshot: snapshotDir,
      ...(dataDir !== undefined ? { dir: dataDir } : {}),
      filesVerified: verified.filesVerified,
      liveChecked: verified.liveChecked,
    };
    io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
    return 0;
  } catch (err) {
    return emitError(
      "conflict",
      err instanceof Error ? err.message : String(err),
      "Select an intact snapshot before restoring.",
      jsonMode,
      io,
      1,
    );
  }
}

function handleRestoreSubcommand(rest: readonly string[], jsonHint: boolean, io: HostCliIo): number {
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(HOST_SUB_USAGE.restore);
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      snapshot: { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  const jsonMode = values.json === true || jsonHint;
  const dryRun = values["dry-run"] === true;
  if (values.help === true) {
    io.stdout(HOST_SUB_USAGE.restore);
    return 0;
  }
  if (positionals.length > 0) {
    return emitError(
      "invalid",
      `Unexpected argument "${positionals[0] ?? ""}".`,
      'Run "pol host restore --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }

  const snapshotDir = validatePathOption(
    "--snapshot <snapshot-dir>",
    values.snapshot,
    'Run "pol host restore --help" for usage.',
    jsonMode,
    io,
  );
  if (typeof snapshotDir === "number") return snapshotDir;
  const targetDir = validatePathOption("--out <target-dir>", values.out, 'Run "pol host restore --help" for usage.', jsonMode, io);
  if (typeof targetDir === "number") return targetDir;

  if (!lstatSync(snapshotDir, { throwIfNoEntry: false })?.isDirectory()) {
    return emitError(
      "not_found",
      `Snapshot directory does not exist: ${snapshotDir}`,
      "Pass an existing snapshot directory to --snapshot.",
      jsonMode,
      io,
      1,
    );
  }
  if (pathsOverlap(snapshotDir, targetDir)) {
    return emitError(
      "invalid",
      `Target directory (${targetDir}) and snapshot directory (${snapshotDir}) must not overlap.`,
      "Pass an empty restore destination outside the snapshot directory.",
      jsonMode,
      io,
      2,
    );
  }

  try {
    const manifestPath = join(snapshotDir, MANIFEST_FILE);
    if (!statSync(manifestPath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Snapshot manifest not found: ${manifestPath}`);
    }
    const fromData = join(snapshotDir, "data");
    const manifest = readManifest(manifestPath);
    checkAgainst(manifest, fromData);
    assertEmptyOrNewTargetDir(targetDir);

    let totalBytes = 0;
    for (const relPath of manifest.keys()) {
      totalBytes += statSync(join(fromData, relPath)).size;
    }

    if (dryRun) {
      const payload = {
        dryRun: true,
        snapshot: snapshotDir,
        out: targetDir,
        filesRestored: manifest.size,
        totalBytes,
      };
      io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
      return 0;
    }

    mkdirSync(targetDir, { recursive: true });
    for (const relPath of manifest.keys()) {
      copyInto(fromData, targetDir, relPath);
      chmodSync(join(targetDir, relPath), (statSync(join(fromData, relPath)).mode & 0o777) | 0o200);
    }
    checkAgainst(manifest, targetDir);

    const payload = {
      dryRun: false,
      snapshot: snapshotDir,
      out: targetDir,
      filesRestored: manifest.size,
      totalBytes,
    };
    io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
    return 0;
  } catch (err) {
    return emitError(
      "conflict",
      err instanceof Error ? err.message : String(err),
      "Verify snapshot integrity and ensure --out points to an empty directory.",
      jsonMode,
      io,
      1,
    );
  }
}

async function handleCopySubcommand(rest: readonly string[], jsonHint: boolean, io: HostCliIo): Promise<number> {
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(HOST_SUB_USAGE.copy);
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  const jsonMode = values.json === true || jsonHint;
  const dryRun = values["dry-run"] === true;
  if (values.help === true) {
    io.stdout(HOST_SUB_USAGE.copy);
    return 0;
  }
  if (positionals.length > 0) {
    return emitError("invalid", `Unexpected argument "${positionals[0] ?? ""}".`, 'Run "pol host copy --help" for usage.', jsonMode, io, 2);
  }

  const dataDir = validatePathOption("--dir <data-dir>", values.dir, 'Run "pol host copy --help" for usage.', jsonMode, io);
  if (typeof dataDir === "number") return dataDir;
  const targetDir = validatePathOption("--out <target-dir>", values.out, 'Run "pol host copy --help" for usage.', jsonMode, io);
  if (typeof targetDir === "number") return targetDir;

  if (!lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory()) {
    return emitError(
      "not_found",
      `Host data directory does not exist: ${dataDir}`,
      "Pass an existing Pol host data directory to --dir.",
      jsonMode,
      io,
      1,
    );
  }
  if (pathsOverlap(dataDir, targetDir)) {
    return emitError(
      "invalid",
      `Target directory (${targetDir}) and data directory (${dataDir}) must not overlap.`,
      "Pass an empty destination outside the live data directory.",
      jsonMode,
      io,
      2,
    );
  }

  try {
    assertEmptyOrNewTargetDir(targetDir);
  } catch (err) {
    return emitError(
      "conflict",
      err instanceof Error ? err.message : String(err),
      "Pass an empty or non-existent target directory to --out.",
      jsonMode,
      io,
      1,
    );
  }

  const migrated = hasMigratedHostDb(dataDir);
  const listed = filesUnder(dataDir);
  const dbPaths = catalogFirst(listed.filter((path) => kindOf(path, migrated) === "database"));
  const filePaths = listed.filter((path) => kindOf(path, migrated) === "file");

  if (dryRun) {
    const blobCount = filePaths.filter((path) => path.startsWith("blobs/")).length;
    const payload = {
      dryRun: true,
      dir: dataDir,
      out: targetDir,
      databases: dbPaths.length,
      linked: blobCount,
      copied: filePaths.length - blobCount,
    };
    io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
    return 0;
  }

  mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  let databases = 0;
  let linked = 0;
  let copied = 0;

  for (const path of dbPaths) {
    if (seenOf(join(dataDir, path)) === undefined) continue;
    mkdirSync(dirname(join(targetDir, path)), { recursive: true });
    await takeDatabase(join(dataDir, path), join(targetDir, path));
    databases += 1;
  }

  for (const path of filePaths) {
    const from = join(dataDir, path);
    const to = join(targetDir, path);
    mkdirSync(dirname(to), { recursive: true });
    if (path.startsWith("blobs/")) {
      try {
        linkSync(from, to);
        linked += 1;
        continue;
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "ENOENT") continue;
      }
    }
    if (copyStill(dataDir, targetDir, path) !== undefined) {
      copied += 1;
    }
  }

  const payload = {
    dryRun: false,
    dir: dataDir,
    out: targetDir,
    databases,
    linked,
    copied,
  };
  io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
  return 0;
}

function handlePushSubcommand(rest: readonly string[], jsonHint: boolean, io: HostCliIo): number {
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(HOST_SUB_USAGE.push);
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      to: { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  const jsonMode = values.json === true || jsonHint;
  const dryRun = values["dry-run"] === true;
  if (values.help === true) {
    io.stdout(HOST_SUB_USAGE.push);
    return 0;
  }
  if (positionals.length > 0) {
    return emitError("invalid", `Unexpected argument "${positionals[0] ?? ""}".`, 'Run "pol host push --help" for usage.', jsonMode, io, 2);
  }

  const backupRoot = validatePathOption("--dir <backup-root>", values.dir, 'Run "pol host push --help" for usage.', jsonMode, io);
  if (typeof backupRoot === "number") return backupRoot;
  if (!lstatSync(backupRoot, { throwIfNoEntry: false })?.isDirectory()) {
    return emitError(
      "not_found",
      `Backup root directory does not exist: ${backupRoot}`,
      "Pass an existing backup root directory to --dir.",
      jsonMode,
      io,
      1,
    );
  }

  if (values.to !== undefined && containsControlChar(values.to)) {
    return emitError("invalid", "--to contains invalid control characters.", "Pass a valid [user@]host:path destination.", jsonMode, io, 2);
  }

  const to = values.to !== undefined && values.to.trim() !== "" ? values.to.trim() : undefined;
  if (dryRun) {
    if (to !== undefined && !RSYNC_DESTINATION.test(to)) {
      return emitError(
        "invalid",
        `${to} is not a valid rsync destination [user@]host:path.`,
        "Format --to as [user@]host:path.",
        jsonMode,
        io,
        2,
      );
    }
    const payload = {
      dryRun: true,
      dir: backupRoot,
      to: to ?? null,
      snapshots: listSnapshots(backupRoot).length,
    };
    io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
    return 0;
  }

  const runRsync = io.rsync ?? defaultRsync;
  let status: HostPushStatus;
  if (to === undefined) {
    status = { at: new Date().toISOString(), to: null, ok: true, error: null };
  } else if (!RSYNC_DESTINATION.test(to)) {
    status = { at: new Date().toISOString(), to, ok: false, error: `${to} is not an rsync destination [user@]host:path` };
  } else {
    const done = runRsync([
      "-aH",
      "--delete",
      "--delay-updates",
      "--exclude=.partial-*",
      "-e",
      "ssh -o BatchMode=yes",
      `${backupRoot}/`,
      to,
    ]);
    const error =
      done.status === 0 ? null : `rsync ended with ${done.status ?? "a signal"}: ${done.stderr.trim().split("\n").slice(-3).join(" ")}`;
    status = { at: new Date().toISOString(), to, ok: error === null, error };
  }

  const tmpPush = join(backupRoot, `${PUSHED_FILE}.tmp`);
  writeFileSync(tmpPush, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(tmpPush, join(backupRoot, PUSHED_FILE));

  if (!status.ok) {
    return emitError(
      "unavailable",
      status.error ?? "Remote snapshot sync failed.",
      "Verify SSH BatchMode connectivity and destination format [user@]host:path.",
      jsonMode,
      io,
      1,
    );
  }

  const payload = {
    dryRun: false,
    dir: backupRoot,
    ...status,
  };
  io.stdout(jsonMode ? stringifyJson({ ok: true, data: payload }) : formatHumanData(payload));
  return 0;
}

/** Runs the `pol host` operational subcommands (status, backup, verify, restore, copy, push). */
export async function runHostCli(argv: readonly string[], io: HostCliIo = DEFAULT_IO): Promise<number> {
  const [sub, ...rest] = argv;
  const jsonHint = argv.includes("--json");

  if (!sub) {
    if (jsonHint) {
      return emitError("invalid", "Missing host subcommand.", 'Run "pol host --help" for usage.', true, io, 2);
    }
    io.stderr(HOST_USAGE);
    return 2;
  }

  if (sub === "--help" || sub === "-h") {
    io.stdout(HOST_USAGE);
    return 0;
  }

  if (!isHostSubcommand(sub)) {
    return emitError("invalid", `Unknown host subcommand "${sub}".`, 'Run "pol host --help" for usage.', jsonHint, io, 2);
  }

  try {
    switch (sub) {
      case "status":
        return handleStatusSubcommand(rest, jsonHint, io);
      case "backup":
        return await handleBackupSubcommand(rest, jsonHint, io);
      case "verify":
        return handleVerifySubcommand(rest, jsonHint, io);
      case "restore":
        return handleRestoreSubcommand(rest, jsonHint, io);
      case "copy":
        return await handleCopySubcommand(rest, jsonHint, io);
      case "push":
        return handlePushSubcommand(rest, jsonHint, io);
    }
  } catch (err) {
    const errCode = err !== null && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
    const isParseErr = errCode.startsWith("ERR_PARSE_ARGS_");
    return emitError(
      isParseErr ? "invalid" : "unavailable",
      err instanceof Error ? err.message : String(err),
      isParseErr ? `Run "pol host ${sub} --help" for usage.` : "Verify host data directory and SQLite database permissions.",
      jsonHint,
      io,
      isParseErr ? 2 : 1,
    );
  }
}

export interface HostCommandDefaults {
  readonly getDataDir?: () => string | undefined;
  readonly now?: () => Date;
  readonly freeBytes?: (dir: string) => number | undefined;
  readonly rsync?: (args: string[]) => { readonly status: number | null; readonly stderr: string } | undefined;
}

function validateCleanPath(
  field: string,
  raw: string | undefined,
): { readonly ok: true; readonly path: string } | Extract<ActionOutcome<never>, { readonly ok: false }> {
  if (!raw || raw.trim() === "") {
    return {
      ok: false,
      error: {
        code: "invalid",
        field,
        retryable: false,
        messageKey: `Argument "${field}" is required.`,
        nextStep: `Pass a valid filesystem path for "${field}".`,
      },
    };
  }
  if (containsControlChar(raw)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field,
        retryable: false,
        messageKey: `Argument "${field}" contains invalid control characters.`,
        nextStep: `Pass a valid filesystem path for "${field}".`,
      },
    };
  }
  return { ok: true, path: resolve(raw) };
}

function paginateStringArray(
  all: readonly string[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly items: readonly string[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let startIndex = 0;
  if (trimmed !== "") {
    const matched = all.indexOf(trimmed);
    if (matched >= 0) {
      startIndex = matched + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
      startIndex = m?.[1] !== undefined ? Math.min(all.length, Number.parseInt(m[1], 10)) : all.length;
    }
  }
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? startIndex + cap : undefined;
  const items = all.slice(startIndex, end);
  if (startIndex + items.length < all.length && items.length > 0) {
    const last = items[items.length - 1];
    return {
      items,
      ...(last !== undefined ? { nextCursor: last } : {}),
    };
  }
  return { items };
}

export function createHostCommands(defaults: HostCommandDefaults = {}): CommandMap {
  return defineCommands({
    status: {
      doc: "Inspect a Pol host data directory read-only without exposing secret keys.",
      effect: "read",
      args: s.object({
        dir: s.optional(s.doc(s.string(4096), "Path to the Pol host data directory (defaults to current runtime directory)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of table names to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        dir: s.string(4096),
        dbExists: s.boolean(),
        cityKeyExists: s.boolean(),
        cityDid: s.optional(s.string(256)),
        tables: s.array(s.string(256), 1000),
        actors: s.int(),
        records: s.int(),
        blobs: s.int(),
        nextCursor: s.optional(s.string(256)),
      }),
      errs: {
        invalid: "Directory path is missing or contains invalid control characters.",
        not_found: "Host data directory does not exist.",
      },
      async run(args) {
        const candidateDir = args.dir ?? defaults.getDataDir?.();
        const checked = validateCleanPath("dir", candidateDir);
        if (!checked.ok) return checked;
        if (!lstatSync(checked.path, { throwIfNoEntry: false })?.isDirectory()) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "dir",
              retryable: false,
              messageKey: `Host data directory does not exist: ${checked.path}`,
              nextStep: "Pass an existing Pol host data directory to dir.",
            },
          };
        }
        const status = inspectHostDataDir(checked.path);
        const hasPagination = args.limit !== undefined || (args.cursor !== undefined && args.cursor.trim() !== "");
        const paged = hasPagination ? paginateStringArray(status.tables, args.limit, args.cursor) : { items: status.tables };
        return {
          ok: true,
          data: {
            ...status,
            tables: paged.items,
            ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
          },
        };
      },
    },
    backup: {
      doc: "Create an online SQLite and hardlinked blob snapshot with MANIFEST.sha256.",
      effect: "write",
      args: s.object({
        dir: s.doc(s.text(4096), "Path to the live Pol host data directory"),
        out: s.doc(s.text(4096), "Path to the backup root directory"),
      }),
      ret: s.object({
        dryRun: s.boolean(),
        dir: s.string(4096),
        out: s.string(4096),
        snapshot: s.string(128),
        snapshotDir: s.string(4096),
        snapshotAt: s.optional(s.string(128)),
        kept: s.int(),
        at: s.string(128),
      }),
      errs: {
        invalid: "Data directory or backup root path is invalid or overlapping.",
        not_found: "Host data directory does not exist.",
        unavailable: "Snapshot creation failed due to free space or SQLite integrity checks.",
      },
      async run(args) {
        const dataCheck = validateCleanPath("dir", args.dir);
        if (!dataCheck.ok) return dataCheck;
        const outCheck = validateCleanPath("out", args.out);
        if (!outCheck.ok) return outCheck;
        if (!lstatSync(dataCheck.path, { throwIfNoEntry: false })?.isDirectory()) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "dir",
              retryable: false,
              messageKey: `Host data directory does not exist: ${dataCheck.path}`,
              nextStep: "Pass an existing Pol host data directory to dir.",
            },
          };
        }
        if (pathsOverlap(dataCheck.path, outCheck.path)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "out",
              retryable: false,
              messageKey: `Backup root (${outCheck.path}) and data directory (${dataCheck.path}) must not overlap.`,
              nextStep: "Choose a backup root outside the live data directory.",
            },
          };
        }
        const nowDate = defaults.now ? defaults.now() : new Date();
        const freeFn = (dir: string): number => defaults.freeBytes?.(dir) ?? defaultFreeBytes(dir);
        const status = await runLiveBackup(dataCheck.path, outCheck.path, nowDate, freeFn);
        if (!status.ok || status.snapshot === null) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: status.error ?? "Snapshot creation failed.",
              nextStep: `Inspect ${join(outCheck.path, STATUS_FILE)} and check SQLite integrity and free disk space.`,
            },
          };
        }
        return {
          ok: true,
          data: {
            dryRun: false,
            dir: dataCheck.path,
            out: outCheck.path,
            snapshot: status.snapshot,
            snapshotDir: join(outCheck.path, status.snapshot),
            ...(status.snapshotAt !== null ? { snapshotAt: status.snapshotAt } : {}),
            kept: status.kept,
            at: status.at,
          },
        };
      },
    },
    verify: {
      doc: "Verify a host backup snapshot against MANIFEST.sha256 and optional live data directory.",
      effect: "read",
      args: s.object({
        snapshot: s.doc(s.text(4096), "Path to the snapshot directory"),
        dir: s.optional(s.doc(s.string(4096), "Optional live Pol host data directory to compare against")),
      }),
      ret: s.object({
        snapshot: s.string(4096),
        dir: s.optional(s.string(4096)),
        filesVerified: s.int(),
        liveChecked: s.boolean(),
      }),
      errs: {
        invalid: "Snapshot or directory path contains invalid characters.",
        not_found: "Snapshot or host data directory does not exist.",
        conflict: "Snapshot failed SHA-256 or live database content verification.",
      },
      async run(args) {
        const snapCheck = validateCleanPath("snapshot", args.snapshot);
        if (!snapCheck.ok) return snapCheck;
        if (!lstatSync(snapCheck.path, { throwIfNoEntry: false })?.isDirectory()) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "snapshot",
              retryable: false,
              messageKey: `Snapshot directory does not exist: ${snapCheck.path}`,
              nextStep: "Pass an existing snapshot directory containing MANIFEST.sha256.",
            },
          };
        }
        let dataDir: string | undefined;
        if (args.dir !== undefined && args.dir.trim() !== "") {
          const dirCheck = validateCleanPath("dir", args.dir);
          if (!dirCheck.ok) return dirCheck;
          if (!lstatSync(dirCheck.path, { throwIfNoEntry: false })?.isDirectory()) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "dir",
                retryable: false,
                messageKey: `Host data directory does not exist: ${dirCheck.path}`,
                nextStep: "Pass an existing Pol host data directory to dir.",
              },
            };
          }
          dataDir = dirCheck.path;
        }
        try {
          const verified = verifySnapshotDir(snapCheck.path, dataDir);
          return {
            ok: true,
            data: {
              snapshot: snapCheck.path,
              ...(dataDir !== undefined ? { dir: dataDir } : {}),
              filesVerified: verified.filesVerified,
              liveChecked: verified.liveChecked,
            },
          };
        } catch (err) {
          return {
            ok: false,
            error: {
              code: "conflict",
              retryable: false,
              messageKey: err instanceof Error ? err.message : String(err),
              nextStep: "Select an intact snapshot before restoring.",
            },
          };
        }
      },
    },
    restore: {
      doc: "Verify MANIFEST.sha256 and restore a host backup snapshot into an empty target directory.",
      effect: "write",
      confirm: true,
      args: s.object({
        snapshot: s.doc(s.text(4096), "Path to the snapshot directory"),
        out: s.doc(s.text(4096), "Empty or new target directory to restore into"),
      }),
      ret: s.object({
        dryRun: s.boolean(),
        snapshot: s.string(4096),
        out: s.string(4096),
        filesRestored: s.int(),
        totalBytes: s.int(),
      }),
      errs: {
        invalid: "Snapshot or target directory path is invalid or overlapping.",
        not_found: "Snapshot directory does not exist.",
        conflict: "Snapshot verification failed or target directory is not empty.",
        needs_approval: "Restoring a host snapshot requires explicit confirmation.",
      },
      async run(args) {
        const snapCheck = validateCleanPath("snapshot", args.snapshot);
        if (!snapCheck.ok) return snapCheck;
        const outCheck = validateCleanPath("out", args.out);
        if (!outCheck.ok) return outCheck;
        if (!lstatSync(snapCheck.path, { throwIfNoEntry: false })?.isDirectory()) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "snapshot",
              retryable: false,
              messageKey: `Snapshot directory does not exist: ${snapCheck.path}`,
              nextStep: "Pass an existing snapshot directory to snapshot.",
            },
          };
        }
        if (pathsOverlap(snapCheck.path, outCheck.path)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "out",
              retryable: false,
              messageKey: `Target directory (${outCheck.path}) and snapshot directory (${snapCheck.path}) must not overlap.`,
              nextStep: "Pass an empty restore destination outside the snapshot directory.",
            },
          };
        }
        try {
          const manifestPath = join(snapCheck.path, MANIFEST_FILE);
          if (!statSync(manifestPath, { throwIfNoEntry: false })?.isFile()) {
            throw new Error(`Snapshot manifest not found: ${manifestPath}`);
          }
          const fromData = join(snapCheck.path, "data");
          const manifest = readManifest(manifestPath);
          checkAgainst(manifest, fromData);
          assertEmptyOrNewTargetDir(outCheck.path);

          let totalBytes = 0;
          for (const relPath of manifest.keys()) {
            totalBytes += statSync(join(fromData, relPath)).size;
          }
          mkdirSync(outCheck.path, { recursive: true });
          for (const relPath of manifest.keys()) {
            copyInto(fromData, outCheck.path, relPath);
            chmodSync(join(outCheck.path, relPath), (statSync(join(fromData, relPath)).mode & 0o777) | 0o200);
          }
          checkAgainst(manifest, outCheck.path);
          return {
            ok: true,
            data: {
              dryRun: false,
              snapshot: snapCheck.path,
              out: outCheck.path,
              filesRestored: manifest.size,
              totalBytes,
            },
          };
        } catch (err) {
          return {
            ok: false,
            error: {
              code: "conflict",
              retryable: false,
              messageKey: err instanceof Error ? err.message : String(err),
              nextStep: "Verify snapshot integrity and ensure out points to an empty directory.",
            },
          };
        }
      },
    },
    copy: {
      doc: "Create a working copy of a live host data directory with online SQLite backup and linked blobs.",
      effect: "write",
      args: s.object({
        dir: s.doc(s.text(4096), "Path to the live Pol host data directory"),
        out: s.doc(s.text(4096), "Empty or new target directory"),
      }),
      ret: s.object({
        dryRun: s.boolean(),
        dir: s.string(4096),
        out: s.string(4096),
        databases: s.int(),
        linked: s.int(),
        copied: s.int(),
      }),
      errs: {
        invalid: "Data directory or target path is invalid or overlapping.",
        not_found: "Host data directory does not exist.",
        conflict: "Target directory already exists and is not empty.",
      },
      async run(args) {
        const dataCheck = validateCleanPath("dir", args.dir);
        if (!dataCheck.ok) return dataCheck;
        const outCheck = validateCleanPath("out", args.out);
        if (!outCheck.ok) return outCheck;
        if (!lstatSync(dataCheck.path, { throwIfNoEntry: false })?.isDirectory()) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "dir",
              retryable: false,
              messageKey: `Host data directory does not exist: ${dataCheck.path}`,
              nextStep: "Pass an existing Pol host data directory to dir.",
            },
          };
        }
        if (pathsOverlap(dataCheck.path, outCheck.path)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "out",
              retryable: false,
              messageKey: `Target directory (${outCheck.path}) and data directory (${dataCheck.path}) must not overlap.`,
              nextStep: "Pass an empty destination outside the live data directory.",
            },
          };
        }
        try {
          assertEmptyOrNewTargetDir(outCheck.path);
        } catch (err) {
          return {
            ok: false,
            error: {
              code: "conflict",
              retryable: false,
              messageKey: err instanceof Error ? err.message : String(err),
              nextStep: "Pass an empty or non-existent target directory to out.",
            },
          };
        }
        const migrated = hasMigratedHostDb(dataCheck.path);
        const listed = filesUnder(dataCheck.path);
        const dbPaths = catalogFirst(listed.filter((path) => kindOf(path, migrated) === "database"));
        const filePaths = listed.filter((path) => kindOf(path, migrated) === "file");
        mkdirSync(outCheck.path, { recursive: true, mode: 0o700 });
        let databases = 0;
        let linked = 0;
        let copied = 0;
        for (const path of dbPaths) {
          if (seenOf(join(dataCheck.path, path)) === undefined) continue;
          mkdirSync(dirname(join(outCheck.path, path)), { recursive: true });
          await takeDatabase(join(dataCheck.path, path), join(outCheck.path, path));
          databases += 1;
        }
        for (const path of filePaths) {
          const from = join(dataCheck.path, path);
          const to = join(outCheck.path, path);
          mkdirSync(dirname(to), { recursive: true });
          if (path.startsWith("blobs/")) {
            try {
              linkSync(from, to);
              linked += 1;
              continue;
            } catch (err) {
              if (err instanceof Error && "code" in err && err.code === "ENOENT") continue;
            }
          }
          if (copyStill(dataCheck.path, outCheck.path, path) !== undefined) {
            copied += 1;
          }
        }
        return {
          ok: true,
          data: {
            dryRun: false,
            dir: dataCheck.path,
            out: outCheck.path,
            databases,
            linked,
            copied,
          },
        };
      },
    },
    push: {
      doc: "Sync host backup snapshots to a remote rsync destination and record pushed.json.",
      effect: "write",
      confirm: true,
      args: s.object({
        dir: s.doc(s.text(4096), "Path to the backup root directory"),
        to: s.optional(s.doc(s.string(2048), "Optional remote rsync destination [user@]host:path")),
      }),
      ret: s.object({
        dryRun: s.boolean(),
        dir: s.string(4096),
        at: s.string(128),
        to: s.optional(s.string(2048)),
        ok: s.boolean(),
      }),
      errs: {
        invalid: "Backup root or rsync destination is invalid.",
        not_found: "Backup root directory does not exist.",
        unavailable: "Remote snapshot sync via rsync failed.",
        needs_approval: "Pushing host snapshots to a remote destination requires explicit confirmation.",
      },
      async run(args) {
        const rootCheck = validateCleanPath("dir", args.dir);
        if (!rootCheck.ok) return rootCheck;
        if (!lstatSync(rootCheck.path, { throwIfNoEntry: false })?.isDirectory()) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "dir",
              retryable: false,
              messageKey: `Backup root directory does not exist: ${rootCheck.path}`,
              nextStep: "Pass an existing backup root directory to dir.",
            },
          };
        }
        if (args.to !== undefined && containsControlChar(args.to)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "to",
              retryable: false,
              messageKey: "Destination contains invalid control characters.",
              nextStep: "Pass a valid [user@]host:path destination.",
            },
          };
        }
        const to = args.to !== undefined && args.to.trim() !== "" ? args.to.trim() : undefined;
        if (to !== undefined && !RSYNC_DESTINATION.test(to)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "to",
              retryable: false,
              messageKey: `${to} is not a valid rsync destination [user@]host:path.`,
              nextStep: "Format to as [user@]host:path.",
            },
          };
        }
        const runRsync = (rsyncArgs: string[]): { readonly status: number | null; readonly stderr: string } =>
          defaults.rsync?.(rsyncArgs) ?? defaultRsync(rsyncArgs);
        let status: HostPushStatus;
        if (to === undefined) {
          status = { at: new Date().toISOString(), to: null, ok: true, error: null };
        } else {
          const done = runRsync([
            "-aH",
            "--delete",
            "--delay-updates",
            "--exclude=.partial-*",
            "-e",
            "ssh -o BatchMode=yes",
            `${rootCheck.path}/`,
            to,
          ]);
          const error =
            done.status === 0
              ? null
              : `rsync ended with ${done.status ?? "a signal"}: ${done.stderr.trim().split("\n").slice(-3).join(" ")}`;
          status = { at: new Date().toISOString(), to, ok: error === null, error };
        }
        const tmpPush = join(rootCheck.path, `${PUSHED_FILE}.tmp`);
        writeFileSync(tmpPush, `${JSON.stringify(status, null, 2)}\n`);
        renameSync(tmpPush, join(rootCheck.path, PUSHED_FILE));
        if (!status.ok) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: true,
              messageKey: status.error ?? "Remote snapshot sync failed.",
              nextStep: "Verify SSH BatchMode connectivity and destination format [user@]host:path.",
            },
          };
        }
        return {
          ok: true,
          data: {
            dryRun: false,
            dir: rootCheck.path,
            at: status.at,
            ...(status.to !== null ? { to: status.to } : {}),
            ok: true,
          },
        };
      },
    },
  });
}
