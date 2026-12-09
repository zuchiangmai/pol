import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type HostBackupStatus,
  type HostCliIo,
  type HostPushStatus,
  type HostStatus,
  inspectHostDataDir,
  runHostCli,
} from "@pol/command/host-ops";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");

const CITY_DID = "did:zu:cityhost0000000000000001";
const CITY_SECRET = "deadbeef00112233445566778899aabbccddeeff00112233445566778899aabb";
const ROTATION_SECRET = "cafebabe99887766554433221100ffeeddccbbaa99887766554433221100ffee";

let workDir = "";
let dataDir = "";
let backupRoot = "";

function runPol(args: readonly string[]): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [POL_BIN, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

async function captureHost(
  args: readonly string[],
  extra?: Omit<HostCliIo, "stdout" | "stderr">,
): Promise<{ readonly code: number; readonly out: string[]; readonly err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runHostCli(args, {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    ...extra,
  });
  return { code, out, err };
}

function assertZeroSecretLeakage(text: string): void {
  expect(text).not.toContain(CITY_SECRET);
  expect(text).not.toContain(ROTATION_SECRET);
}

function seedLiveHostDataDir(target: string): DatabaseSync {
  mkdirSync(target, { recursive: true });
  const db = new DatabaseSync(join(target, "host.sqlite"));
  db.exec(`
    pragma journal_mode = wal;
    pragma wal_autocheckpoint = 0;
    create table heads (cid blob not null, by_did text not null, type text not null, key text not null, at integer not null);
    create table bodies (cid blob primary key, bytes blob not null);
  `);
  const insertHead = db.prepare("insert into heads (cid, by_did, type, key, at) values (?, ?, ?, ?, ?)");
  insertHead.run(new Uint8Array([1]), "did:zu:alice0000000000000000001", "note/item", "n1", 1000);
  insertHead.run(new Uint8Array([2]), "did:zu:alice0000000000000000001", "note/item", "n2", 2000);
  insertHead.run(new Uint8Array([3]), "did:zu:bob000000000000000000002", "note/item", "n3", 3000);

  writeFileSync(
    join(target, "city.json"),
    JSON.stringify({
      did: CITY_DID,
      secret: CITY_SECRET,
      rotation: { curve: "p256", secret: ROTATION_SECRET },
    }),
  );

  mkdirSync(join(target, "blobs", "ab"), { recursive: true });
  mkdirSync(join(target, "blobs", "tmp"), { recursive: true });
  writeFileSync(join(target, "blobs", "ab", "bafkrei1"), "immutable-blob-one", { mode: 0o444 });
  writeFileSync(join(target, "blobs", "ab", "bafkrei2"), "mutable-blob-two", { mode: 0o644 });
  writeFileSync(join(target, "blobs", "tmp", "inflight"), "transient-upload");

  mkdirSync(join(target, "social", "city_1", "x"), { recursive: true });
  writeFileSync(join(target, "social", "city_1", "queue.json"), '[{"id":"q1"}]\n');
  writeFileSync(join(target, "social", "city_1", "pending.json"), '{"pkce":"do-not-backup"}\n');
  writeFileSync(join(target, "social", "city_1", "x", "token.json"), '{"accessToken":"secret-oauth"}\n');

  return db;
}

const utcDay = (day: number): Date => new Date(Date.UTC(2026, 11, day, 12, 0, 0));

beforeAll(() => {
  if (!existsSync(POL_BIN)) {
    const binName = process.platform === "win32" ? "rolldown.cmd" : "rolldown";
    execFileSync(join(REPO_ROOT, "node_modules", ".bin", binName), ["-c", "apps/cli/rolldown.config.mjs"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
});

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "pol-cli-host-backup-"));
  dataDir = join(workDir, "data");
  backupRoot = join(workDir, "backups");
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

test("pol host --help and all subcommand --help flags exit 0", async () => {
  const topHelp = await captureHost(["--help"]);
  expect(topHelp.code).toBe(0);
  const topText = topHelp.out.join("\n");
  for (const sub of ["status", "backup", "verify", "restore", "copy", "push"] as const) {
    expect(topText).toContain(`pol host ${sub}`);
    const subHelp = await captureHost([sub, "--help"]);
    expect(subHelp.code).toBe(0);
    expect(subHelp.out.join("\n")).toContain(`Usage: pol host ${sub}`);
  }
});

test("pol host backup, verify, restore, copy, and status work end-to-end via compiled pol.mjs without leaking secrets", () => {
  const liveDb = seedLiveHostDataDir(dataDir);
  try {
    const dryBackup = runPol(["host", "backup", "--dir", dataDir, "--out", backupRoot, "--dry-run", "--json"]);
    expect(dryBackup.status, dryBackup.stderr).toBe(0);
    assertZeroSecretLeakage(dryBackup.stdout + dryBackup.stderr);
    expect(existsSync(backupRoot)).toBe(false);
    const dryBackupJson = JSON.parse(dryBackup.stdout) as {
      readonly ok: boolean;
      readonly data: { readonly dryRun: boolean; readonly databases: number; readonly files: number; readonly roomOk: boolean };
    };
    expect(dryBackupJson.ok).toBe(true);
    expect(dryBackupJson.data).toMatchObject({
      dryRun: true,
      databases: 1,
      files: 4,
      roomOk: true,
    });

    const liveBackup = runPol(["host", "backup", "--dir", dataDir, "--out", backupRoot, "--json"]);
    expect(liveBackup.status, liveBackup.stderr).toBe(0);
    assertZeroSecretLeakage(liveBackup.stdout + liveBackup.stderr);
    const backupJson = JSON.parse(liveBackup.stdout) as {
      readonly ok: boolean;
      readonly data: {
        readonly dryRun: boolean;
        readonly snapshot: string;
        readonly snapshotDir: string;
        readonly kept: number;
      };
    };
    expect(backupJson.ok).toBe(true);
    expect(backupJson.data.dryRun).toBe(false);
    expect(backupJson.data.kept).toBe(1);

    const snapshotDir = backupJson.data.snapshotDir;
    expect(existsSync(join(snapshotDir, "MANIFEST.sha256"))).toBe(true);
    expect(existsSync(join(snapshotDir, "SOURCE.json"))).toBe(true);
    expect(existsSync(join(snapshotDir, "data", "blobs", "tmp"))).toBe(false);
    expect(existsSync(join(snapshotDir, "data", "social", "city_1", "queue.json"))).toBe(true);
    expect(existsSync(join(snapshotDir, "data", "social", "city_1", "pending.json"))).toBe(false);
    expect(existsSync(join(snapshotDir, "data", "social", "city_1", "x"))).toBe(false);

    const lastStatus = JSON.parse(readFileSync(join(backupRoot, "last.json"), "utf8")) as HostBackupStatus;
    expect(lastStatus.ok).toBe(true);
    expect(lastStatus.snapshot).toBe(backupJson.data.snapshot);
    expect(lastStatus.kept).toBe(1);

    expect(statSync(join(snapshotDir, "data", "blobs", "ab", "bafkrei1")).ino).toBe(statSync(join(dataDir, "blobs", "ab", "bafkrei1")).ino);

    const verifySnap = runPol(["host", "verify", "--snapshot", snapshotDir, "--dir", dataDir, "--json"]);
    expect(verifySnap.status, verifySnap.stderr).toBe(0);
    assertZeroSecretLeakage(verifySnap.stdout + verifySnap.stderr);
    expect(JSON.parse(verifySnap.stdout)).toEqual({
      ok: true,
      data: {
        snapshot: snapshotDir,
        dir: dataDir,
        filesVerified: 5,
        liveChecked: true,
      },
    });

    const restoreTarget = join(workDir, "restored");
    const dryRestore = runPol(["host", "restore", "--snapshot", snapshotDir, "--out", restoreTarget, "--dry-run", "--json"]);
    expect(dryRestore.status, dryRestore.stderr).toBe(0);
    expect(existsSync(restoreTarget)).toBe(false);
    expect(JSON.parse(dryRestore.stdout)).toMatchObject({
      ok: true,
      data: { dryRun: true, filesRestored: 5 },
    });

    const liveRestore = runPol(["host", "restore", "--snapshot", snapshotDir, "--out", restoreTarget, "--json"]);
    expect(liveRestore.status, liveRestore.stderr).toBe(0);
    assertZeroSecretLeakage(liveRestore.stdout + liveRestore.stderr);
    expect(JSON.parse(liveRestore.stdout)).toMatchObject({
      ok: true,
      data: { dryRun: false, out: restoreTarget, filesRestored: 5 },
    });

    const restoredStatus: HostStatus = inspectHostDataDir(restoreTarget);
    expect(restoredStatus).toEqual({
      dir: restoreTarget,
      dbExists: true,
      cityKeyExists: true,
      cityDid: CITY_DID,
      tables: ["bodies", "heads"],
      actors: 2,
      records: 3,
      blobs: 2,
    });

    const nonEmptyRestore = runPol(["host", "restore", "--snapshot", snapshotDir, "--out", restoreTarget, "--json"]);
    expect(nonEmptyRestore.status).toBe(1);
    expect(JSON.parse(nonEmptyRestore.stdout)).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });

    const copyTarget = join(workDir, "copied");
    const dryCopy = runPol(["host", "copy", "--dir", dataDir, "--out", copyTarget, "--dry-run", "--json"]);
    expect(dryCopy.status, dryCopy.stderr).toBe(0);
    expect(existsSync(copyTarget)).toBe(false);
    expect(JSON.parse(dryCopy.stdout)).toEqual({
      ok: true,
      data: {
        dryRun: true,
        dir: dataDir,
        out: copyTarget,
        databases: 1,
        linked: 2,
        copied: 2,
      },
    });

    const liveCopy = runPol(["host", "copy", "--dir", dataDir, "--out", copyTarget, "--json"]);
    expect(liveCopy.status, liveCopy.stderr).toBe(0);
    assertZeroSecretLeakage(liveCopy.stdout + liveCopy.stderr);
    expect(JSON.parse(liveCopy.stdout)).toEqual({
      ok: true,
      data: {
        dryRun: false,
        dir: dataDir,
        out: copyTarget,
        databases: 1,
        linked: 2,
        copied: 2,
      },
    });
    expect(statSync(join(copyTarget, "blobs", "ab", "bafkrei2")).ino).toBe(statSync(join(dataDir, "blobs", "ab", "bafkrei2")).ino);
    expect(statSync(join(copyTarget, "city.json")).ino).not.toBe(statSync(join(dataDir, "city.json")).ino);

    const hostStatusRes = runPol(["host", "status", "--dir", copyTarget, "--json"]);
    expect(hostStatusRes.status, hostStatusRes.stderr).toBe(0);
    assertZeroSecretLeakage(hostStatusRes.stdout + hostStatusRes.stderr);
    expect(JSON.parse(hostStatusRes.stdout)).toEqual({
      ok: true,
      data: {
        dir: copyTarget,
        dbExists: true,
        cityKeyExists: true,
        cityDid: CITY_DID,
        tables: ["bodies", "heads"],
        actors: 2,
        records: 3,
        blobs: 2,
      },
    });
  } finally {
    liveDb.close();
  }
});

test("pol host verify and restore detect tampered files, extra files, and live data drift", async () => {
  const liveDb = seedLiveHostDataDir(dataDir);
  try {
    const backed = await captureHost(["backup", "--dir", dataDir, "--out", backupRoot, "--json"], {
      now: () => utcDay(10),
    });
    expect(backed.code).toBe(0);
    const snapDir = join(backupRoot, "20261210T120000Z");

    const blobInSnap = join(snapDir, "data", "blobs", "ab", "bafkrei2");
    chmodSync(blobInSnap, 0o600);
    writeFileSync(blobInSnap, "tampered-payload");

    const tamperedVerify = runPol(["host", "verify", "--snapshot", snapDir, "--json"]);
    expect(tamperedVerify.status).toBe(1);
    expect(JSON.parse(tamperedVerify.stdout)).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });

    const blockedTarget = join(workDir, "never-created");
    const tamperedRestore = runPol(["host", "restore", "--snapshot", snapDir, "--out", blockedTarget, "--json"]);
    expect(tamperedRestore.status).toBe(1);
    expect(existsSync(blockedTarget)).toBe(false);

    writeFileSync(blobInSnap, "mutable-blob-two");
    expect(runPol(["host", "verify", "--snapshot", snapDir, "--json"]).status).toBe(0);

    const extraFile = join(snapDir, "data", "unexpected.txt");
    writeFileSync(extraFile, "intruder");
    expect(runPol(["host", "verify", "--snapshot", snapDir, "--json"]).status).toBe(1);
    rmSync(extraFile);

    liveDb
      .prepare("insert into heads (cid, by_did, type, key, at) values (?, ?, ?, ?, ?)")
      .run(new Uint8Array([9]), "did:zu:carol000000000000000003", "note/item", "n9", 9000);
    const driftedVerify = runPol(["host", "verify", "--snapshot", snapDir, "--dir", dataDir, "--json"]);
    expect(driftedVerify.status).toBe(1);
    expect(JSON.parse(driftedVerify.stdout)).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
  } finally {
    liveDb.close();
  }
});

test("pol host backup keeps 7 snapshots with hardlinked unchanged files and pol host push records pushed.json", async () => {
  const liveDb = seedLiveHostDataDir(dataDir);
  liveDb.close();

  for (let d = 1; d <= 8; d++) {
    const res = await captureHost(["backup", "--dir", dataDir, "--out", backupRoot, "--json"], {
      now: () => utcDay(d),
    });
    expect(res.code).toBe(0);
  }

  const entries = readdirSync(backupRoot).sort();
  expect(entries).toEqual([
    "20261202T120000Z",
    "20261203T120000Z",
    "20261204T120000Z",
    "20261205T120000Z",
    "20261206T120000Z",
    "20261207T120000Z",
    "20261208T120000Z",
    "last.json",
  ]);

  expect(statSync(join(backupRoot, "20261202T120000Z", "data", "city.json")).ino).toBe(
    statSync(join(backupRoot, "20261208T120000Z", "data", "city.json")).ino,
  );

  const badDestDry = await captureHost(["push", "--dir", backupRoot, "--to", "--rsh=evil", "--dry-run", "--json"]);
  expect(badDestDry.code).toBe(2);
  expect(existsSync(join(backupRoot, "pushed.json"))).toBe(false);

  const localOnlyPush = await captureHost(["push", "--dir", backupRoot, "--json"]);
  expect(localOnlyPush.code).toBe(0);
  const localPushed = JSON.parse(readFileSync(join(backupRoot, "pushed.json"), "utf8")) as HostPushStatus;
  expect(localPushed).toMatchObject({ to: null, ok: true, error: null });

  const rsyncCalls: string[][] = [];
  const remoteDest = "backup@vault.example:/srv/pol/backups/";
  const okPush = await captureHost(["push", "--dir", backupRoot, "--to", remoteDest, "--json"], {
    rsync: (args) => {
      rsyncCalls.push(args);
      return { status: 0, stderr: "" };
    },
  });
  expect(okPush.code).toBe(0);
  expect(rsyncCalls).toHaveLength(1);
  expect(rsyncCalls[0]?.slice(-2)).toEqual([`${backupRoot}/`, remoteDest]);

  const failPush = await captureHost(["push", "--dir", backupRoot, "--to", remoteDest, "--json"], {
    rsync: () => ({ status: 255, stderr: "ssh: connect to host vault.example: Connection refused\n" }),
  });
  expect(failPush.code).toBe(1);
  const failedPushed = JSON.parse(readFileSync(join(backupRoot, "pushed.json"), "utf8")) as HostPushStatus;
  expect(failedPushed.ok).toBe(false);
  expect(failedPushed.error).toContain("Connection refused");
});
