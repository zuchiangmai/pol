// pol: the web's LAN sync session against the desktop app's own, through its debug-only `health sync-pipe` (a Rust
// session over stdin/stdout, frames as a u32 big-endian length and the bytes). A web database and a Rust profile, each
// with different synthetic data, sync in one session; both end up to date with equal digests, and a second session
// sends nothing. Local only: skipped when the desktop repository's debug binary isn't next to this one
// (`cargo build -p health` there), as the desktop's web-import-check is.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { afterAll, describe, expect, it } from "vitest";
import { createHandlers, type PlainFiles } from "../src/client/db/handlers.ts";
import {
  applySettings,
  defaultSyncState,
  inventoryText,
  type Settings,
  type SettingsHere,
  type SyncState,
} from "../src/client/lib/health/db/sync.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { createSessionHost } from "../src/client/lib/health/sync/host.ts";
import { Session, WEB_LIMITS } from "../src/client/lib/health/sync/session.ts";
import { uuidv7 } from "../src/client/lib/health/uuidv7.ts";
import { freshDb } from "./sqlite.ts";

const BIN = join(import.meta.dirname, "..", "..", "..", "..", "health", "target", "debug", "health");
const has = existsSync(BIN) && spawnSync(BIN, ["sync-pipe", "--help"]).status === 0;
const root = mkdtempSync(join(tmpdir(), "pol-sync-pipe-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

function rustProfile() {
  const dir = mkdtempSync(join(root, "rust-"));
  const env = { ...process.env, HEALTH_DATA_DIR: dir, HEALTH_ROOT_KEY_FILE: join(dir, "k") };
  const run = (...args: string[]) => {
    const r = spawnSync(BIN, args, { env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`health ${args.join(" ")}: ${r.stderr}`);
  };
  run("init");
  for (const v of ["70.1", "70.4", "69.8"]) run("add", "loinc:29463-7", v, "--unit", "kg");
  return env;
}

function webDevice() {
  const dir = mkdtempSync(join(root, "web-"));
  const db = freshDb(join(dir, "health.db"));
  seedMetrics(db);
  const files: PlainFiles = {
    path: (n) => join(dir, n),
    write: (p, b) => writeFileSync(p, b),
    read: (p) => new Uint8Array(readFileSync(p)),
    remove: (p) => rmSync(p, { force: true }),
  };
  const h = createHandlers(db, { files });
  const d = { state: { ...defaultSyncState(), joined: true } as SyncState, kept: { whoop: null } as SettingsHere };
  const kept = {
    state: async () => structuredClone(d.state),
    save: async (s: SyncState) => {
      d.state = structuredClone(s);
    },
    settings: async () => {
      const { whoop: _, ...s } = d.kept;
      return s as Settings;
    },
    apply: async (incoming: Settings) => {
      const { next, applied } = applySettings(d.kept, incoming, Date.now());
      d.kept = next;
      return applied;
    },
  };
  const host = createSessionHost({ deviceId: `${"f".repeat(31)}1`, db: h, kept });
  /* an import over 3 rows, so it goes in parts at batch_rows 3 */
  const now = Date.now();
  const { importId } = begin(db, { connector: "whoop", externalId: "u1", name: "WHOOP" }, "t", null, { uid: uuidv7({ now: () => now }) });
  write(
    db,
    importId,
    Array.from({ length: 8 }, (_, i) => ({ metric: "loinc:40443-4", start_ms: now - 86_400_000 + i * 60_000, tz_min: 480, value: 50 + i })),
  );
  finish(db, importId, { now });
  h.enterManual({ entries: [{ metric: "loinc:8302-2", value: 172, unit: "cm", at: { ms: now - 3_600_000, tz_min: 480 } }] });
  return { host, digest: async () => hex(sha256(new TextEncoder().encode(inventoryText(await host.inventory())))) };
}

/** One session: this side's Session against a sync-pipe process */
async function viaPipe(env: NodeJS.ProcessEnv, host: Parameters<typeof Session.start>[0]) {
  const child = spawn(BIN, ["sync-pipe", "--allow", "--batch-rows", "3"], { env });
  const got: Uint8Array[] = [];
  let buf = Buffer.alloc(0);
  child.stdout.on("data", (c: Buffer) => {
    buf = Buffer.concat([buf, c]);
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0);
      if (buf.length < 4 + n) break;
      got.push(new Uint8Array(buf.subarray(4, 4 + n)));
      buf = buf.subarray(4 + n);
    }
  });
  let err = "";
  child.stderr.on("data", (c: Buffer) => {
    err += c.toString();
  });
  const exited = new Promise<void>((done) => child.on("close", () => done()));
  let gone = false;
  void exited.then(() => {
    gone = true;
  });
  const s = await Session.start(host, Date.now(), "web", null, { ...WEB_LIMITS, batchRows: 3 });
  const t0 = Date.now();
  for (;;) {
    for (let f = await s.poll(Date.now()); f; f = await s.poll(Date.now())) {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(f.length);
      if (!gone) child.stdin.write(Buffer.concat([len, Buffer.from(f)]));
    }
    while (got.length) await s.onFrame(Date.now(), got.shift() as Uint8Array).catch(() => {});
    if (s.isFinished && !got.length && gone) break;
    if (s.isFinished && !got.length) child.stdin.end();
    if (Date.now() - t0 > 30_000) throw new Error(`stuck: ${JSON.stringify(s.status)} / ${err}`);
    await new Promise((r) => setTimeout(r, 5));
  }
  await exited;
  const last = err.trim().split("\n").at(-1) ?? "{}";
  return { web: s, rust: JSON.parse(last) as { status: { state: string }; report: { packs: number }; digest: string }, err };
}

describe.skipIf(!has)("the web's LAN sync session against the desktop's (health sync-pipe)", () => {
  it("syncs a web database and a Rust profile both ways, up to date with equal digests, then sends nothing", async () => {
    const env = rustProfile();
    const web = webDevice();
    const one = await viaPipe(env, web.host);
    expect(one.web.status, one.err).toEqual({ state: "up_to_date" });
    expect(one.rust.status.state).toBe("up_to_date");
    expect(one.web.report.packs).toBeGreaterThan(0);
    expect(one.rust.report.packs).toBeGreaterThan(0);
    expect(await web.digest()).toBe(one.rust.digest);
    const two = await viaPipe(env, web.host);
    expect([two.web.status.state, two.rust.status.state]).toEqual(["up_to_date", "up_to_date"]);
    expect(two.web.report.packs + two.rust.report.packs).toBe(0);
  }, 90_000);
});
