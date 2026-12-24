import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHandlers, type PlainFiles } from "../src/client/db/handlers.ts";
import { erase } from "../src/client/lib/health/db/erase.ts";
import { HLC_SHIFT } from "../src/client/lib/health/db/hlc.ts";
import { mergeFrom } from "../src/client/lib/health/db/merge.ts";
import { exportSubset } from "../src/client/lib/health/db/subset.ts";
import {
  applySettings,
  defaultSyncState,
  type Inventory,
  inventoryText,
  type Settings,
  type SettingsHere,
  type SyncState,
} from "../src/client/lib/health/db/sync.ts";
import { packCheck } from "../src/client/lib/health/db/sync-pack.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { collect, unpackExport } from "../src/client/lib/health/export/pack.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { createSessionHost } from "../src/client/lib/health/sync/host.ts";
import { type Limits, Session, type Status, WEB_LIMITS } from "../src/client/lib/health/sync/session.ts";
import { uuidv7 } from "../src/client/lib/health/uuidv7.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const T0 = Math.floor(Date.now() / 1000) * 1000;
const RHR = "loinc:40443-4";
const DAY = 86_400_000;
const SMALL: Limits = { ...WEB_LIMITS, batchRows: 100 };

const root = mkdtempSync(join(tmpdir(), "pol-sync-session-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

class Rng {
  private s: bigint;
  constructor(seed: number) {
    this.s = BigInt(seed) | 1n;
  }
  next(): bigint {
    const M = (1n << 64n) - 1n;
    this.s ^= this.s >> 12n;
    this.s = (this.s ^ (this.s << 25n)) & M;
    this.s ^= this.s >> 27n;
    return (this.s * 0x2545f4914f6cdd1dn) & M;
  }
  below(n: number): number {
    return Number(this.next() % BigInt(n));
  }
}

interface Device {
  name: string;
  db: NodeDb;
  id: string;
  state: SyncState;
  kept: SettingsHere;
  dir: string;
  h: ReturnType<typeof createHandlers>;
}

let made = 0;
function device(joined = true): Device {
  made++;
  const dir = mkdtempSync(join(root, `d${made}-`));
  const db = freshDb(join(dir, "health.db"));
  seedMetrics(db);
  const files: PlainFiles = {
    path: (n) => join(dir, n),
    write: (p, b) => writeFileSync(p, b),
    read: (p) => new Uint8Array(readFileSync(p)),
    remove: (p) => rmSync(p, { force: true }),
  };
  return {
    name: `d${made}`,
    db,
    id: made.toString(16).padStart(32, "0"),
    state: { ...defaultSyncState(), joined },
    kept: { whoop: null },
    dir,
    h: createHandlers(db, { files, now: () => T0 }),
  };
}

function host(d: Device) {
  return createSessionHost({
    deviceId: d.id,
    db: d.h,
    kept: {
      state: async () => structuredClone(d.state),
      update: async <T>(fn: (s: SyncState) => T): Promise<T> => {
        const s = structuredClone(d.state);
        const out = fn(s);
        d.state = s;
        return out;
      },
      settings: async () => {
        const { whoop: _, ...s } = d.kept;
        return s as Settings;
      },
      apply: async (incoming) => {
        const { next, applied } = applySettings(d.kept, incoming, T0 + 10);
        d.kept = next;
        return applied;
      },
    },
  });
}

const session = (d: Device, limits: Limits = SMALL) => Session.start(host(d), d.name, null, limits);

function importRows(db: NodeDb, t0: number, n: number, now: number, value = (i: number) => 50 + (i % 30)): { id: number; uid: string } {
  const { importId, uid } = begin(db, { connector: "whoop", externalId: "u1", name: "WHOOP" }, "t", null, {
    uid: uuidv7({ now: () => now }),
  });
  write(
    db,
    importId,
    Array.from({ length: n }, (_, i) => ({ metric: RHR, start_ms: t0 + i * 60_000, tz_min: 480, value: value(i) })),
  );
  finish(db, importId, { now });
  return { id: importId, uid };
}

const inv = async (d: Device): Promise<Inventory> => host(d).inventory();
const digest = async (d: Device) => inventoryText(await inv(d));

async function pump(a: Session, b: Session, now: number, r: Rng, cut?: number): Promise<number> {
  let moved = 0;
  for (;;) {
    let idle = true;
    const first = r.below(2);
    for (const side of [first, 1 - first]) {
      const burst = 1 + r.below(4);
      for (let k = 0; k < burst; k++) {
        const [from, to] = side === 0 ? [a, b] : [b, a];
        const f = await from.poll(now);
        if (!f) break;
        idle = false;
        moved++;
        await to.onFrame(now, f).catch(() => {});
        if (cut !== undefined && moved >= cut) return moved;
      }
    }
    if (idle) return moved;
  }
}

async function syncPair(a: Device, b: Device, now: number, r: Rng): Promise<[Status, Status]> {
  const [sa, sb] = [await session(a), await session(b)];
  await pump(sa, sb, now, r);
  expect(sa.isFinished && sb.isFinished, `a session didn't end: ${JSON.stringify([sa.status, sb.status])}`).toBe(true);
  return [sa.status, sb.status];
}

async function pumpUntil(a: Session, b: Session, now: number, r: Rng, until: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100_000; i++) {
    if (await until()) return;
    if ((await pump(a, b, now, r, 1)) === 0) return;
  }
  throw new Error("never reached");
}
const wanting = (s: Session) => s.status.state === "syncing" && s.status.wanted > 0;
const UP: Status = { state: "up_to_date" };

describe("LAN sync sessions between devices that keep no files", () => {
  it("equal devices are up to date from their hellos", async () => {
    const [a, b] = [device(), device()];
    expect(await syncPair(a, b, T0, new Rng(1))).toEqual([UP, UP]);
    expect(Object.values(a.state.peers).every((p) => p.up_to_date && p.last_synced === T0)).toBe(true);
  });

  it("two devices exchange what each lacks in one session, a large import in parts", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(2);
    for (let i = 0; i < 5; i++) importRows(a.db, T0 - DAY + i * 3_600_000, 30, T0);
    importRows(b.db, T0 - 2 * DAY, 250, T0);
    expect(await syncPair(a, b, T0 + 1000, r)).toEqual([UP, UP]);
    expect(await digest(a)).toBe(await digest(b));
    expect(await syncPair(a, b, T0 + 2000, r)).toEqual([UP, UP]);
  });

  it("a device asks before its first sync, and a no ends both sides", async () => {
    const [a, b] = [device(), device(false)];
    importRows(a.db, T0 - DAY, 10, T0);
    const r = new Rng(3);
    let [sa, sb] = [await session(a), await session(b)];
    expect(sb.status).toEqual({ state: "asking", question: { ask: "join", imports: 0 } });
    await pump(sa, sb, T0, r);
    expect(sa.isFinished).toBe(false);
    await sb.answer(T0, false);
    await pump(sa, sb, T0, r);
    expect(sa.status).toEqual({ state: "ended", code: "declined" });
    expect(b.state.joined).toBe(false);
    [sa, sb] = [await session(a), await session(b)];
    await pump(sa, sb, T0, r);
    await sb.answer(T0, true);
    await pump(sa, sb, T0, r);
    expect([sa.status, sb.status]).toEqual([UP, UP]);
    expect(b.state.joined).toBe(true);
  });

  it("a large erase asks, and not now pauses sync", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(4);
    const ids = Array.from({ length: 25 }, (_, i) => importRows(a.db, T0 - DAY + i * 3_600_000, 2, T0).id);
    importRows(a.db, T0 - 5 * DAY, 90, T0);
    await syncPair(a, b, T0 + 1, r);
    for (const id of ids.slice(0, 22)) erase(a.db, id, { now: T0 + 2 });
    let [sa, sb] = [await session(a), await session(b)];
    await pump(sa, sb, T0 + 3, r);
    expect(sb.status).toEqual({ state: "asking", question: { ask: "erase", imports: 22, rows: 44 } });
    await sb.answer(T0 + 3, false);
    await pump(sa, sb, T0 + 3, r);
    expect(sa.status).toEqual({ state: "ended", code: "paused" });
    expect(b.state.paused).toBe(true);
    expect((await session(b)).status).toEqual({ state: "ended", code: "paused" });
    b.state.paused = false;
    [sa, sb] = [await session(a), await session(b)];
    await pump(sa, sb, T0 + 5, r);
    await sb.answer(T0 + 5, true);
    await pump(sa, sb, T0 + 5, r);
    expect(await digest(a)).toBe(await digest(b));
    erase(a.db, ids[22] as number, { now: T0 + 6 });
    expect((await syncPair(a, b, T0 + 7, r))[1]).toEqual(UP);
  });

  it("an interrupted split import resumes where it stopped, and the cursor goes once it is complete", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(5);
    importRows(a.db, T0 - 3 * DAY, 450, T0);
    const [sa, sb] = [await session(a), await session(b)];
    for (let tries = 0; !Object.keys(b.state.resume).length; tries++) {
      expect(tries).toBeLessThan(10_000);
      await pump(sa, sb, T0, r, 1);
    }
    const [sa2, sb2] = [await session(a), await session(b)];
    await pump(sa2, sb2, T0 + 1, r);
    expect([sa2.status, sb2.status]).toEqual([UP, UP]);
    expect(sb2.report.packs).toBeLessThan(5);
    expect(b.state.resume).toEqual({});
  });

  it("what a merge can't make equal is cached, and the next session ends at once; retried after a day", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(6);
    const code = "x:ocr/test";
    for (const [i, [d, unit]] of (
      [
        [a, "mg"],
        [b, "g"],
      ] as const
    ).entries()) {
      d.db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, 'test', ?, 'instant')", [code, unit]);
      const { importId } = begin(d.db, { connector: "ocr", externalId: `photo${i}`, name: "OCR" }, "t", null, {
        uid: uuidv7({ now: () => T0 }),
      });
      write(d.db, importId, [{ metric: code, start_ms: T0 - 5000, tz_min: 480, value: 5, unit }]);
      finish(d.db, importId, { now: T0 });
    }
    expect(await syncPair(a, b, T0 + 2, r)).toEqual([
      { state: "partly", skipped: 0 },
      { state: "partly", skipped: 0 },
    ]);
    expect(await syncPair(a, b, T0 + 2, r)).toEqual([
      { state: "partly", skipped: 2 },
      { state: "partly", skipped: 2 },
    ]);
    const [sa, sb] = [await session(a), await session(b)];
    await pump(sa, sb, T0 + 3, r);
    expect([sa.report.packs, sb.report.packs]).toEqual([0, 0]);
    expect(sa.status).toEqual({ state: "partly", skipped: 2 });
    b.db.exec("UPDATE metric SET unit = 'mg' WHERE code = ?", [code]);
    expect((await syncPair(a, b, T0 + 4, r))[0]).toEqual({ state: "partly", skipped: 2 });
    expect(await syncPair(a, b, T0 + DAY + 10, r)).toEqual([UP, UP]);
  });

  it("an import the other device lists but never sends is left alone for a day instead of asked for every time", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(9);
    const { uid } = importRows(a.db, T0 - DAY, 5, T0);
    const real = host(b);
    const empty = async () =>
      ({ merge: { refusedImports: 0, refusedCorrections: 0 }, restoredBlobs: 0 }) as Awaited<ReturnType<typeof real.takePack>>;
    const sb = await Session.start({ ...real, takePack: empty }, b.name, null, SMALL);
    await pump(await session(a), sb, T0 + 1, r);
    expect(b.state.skip.map((k) => [k.what, k.until])).toContainEqual([`i ${uid}`, T0 + 1 + DAY]);
    expect(await syncPair(a, b, T0 + DAY + 10, r)).toEqual([UP, UP]);
  });

  it("the profile and the WHOOP stop reach the other device", async () => {
    const [a, b] = [device(), device()];
    b.kept = { whoop: { connectedAt: T0 - 10_000 } };
    a.kept = {
      whoop: null,
      profile: { set_at: (BigInt(T0) << HLC_SHIFT).toString(), set_by: a.id, birth: "1985-04", gender: "Male" },
      whoop_stopped: { at: T0, set_at: ((BigInt(T0) << HLC_SHIFT) + 1n).toString(), set_by: a.id },
    };
    const [sa, sb] = [await session(a), await session(b)];
    await pump(sa, sb, T0 + 1, new Rng(8));
    expect([sa.status, sb.status]).toEqual([UP, UP]);
    expect(sb.report.whoop_disconnected).toBe(true);
    expect(b.kept.whoop).toBeNull();
    expect(b.kept.profile?.birth).toBe("1985-04");
  });

  it("a peer over the limits or out of turn ends the session, and a bye goes out", async () => {
    const p = device();
    const f = (kind: string, last: number, body: Uint8Array) => Uint8Array.from([kind.charCodeAt(0), last, ...body]);
    const code = (s: Session) => (s.status.state === "ended" ? s.status.code : JSON.stringify(s.status));
    let s = await session(p, { ...WEB_LIMITS, control: 1000 });
    await s.onFrame(T0, f("c", 0, new Uint8Array(900).fill(32)));
    await expect(s.onFrame(T0, f("c", 1, new Uint8Array(200).fill(32)))).rejects.toMatchObject({ code: "sync_large" });
    expect(code(s)).toBe("sync_large");
    s = await session(p);
    await expect(s.onFrame(T0, f("x", 1, new Uint8Array()))).rejects.toMatchObject({ code: "sync_frame" });
    s = await session(p);
    await expect(s.onFrame(T0, new Uint8Array(16 * 1024 + 1).fill(0x63))).rejects.toMatchObject({ code: "sync_frame" });
    const json = (m: unknown) => new TextEncoder().encode(JSON.stringify(m));
    for (const m of [
      { t: "pack", bytes: 10, password: "x", imports: 0 },
      { t: "served" },
      { t: "want", imports: [], after: {}, corrections: false, settings: false, aliases: false, chat: false, blobs: [] },
    ]) {
      s = await session(p);
      await expect(s.onFrame(T0, f("c", 1, json(m)))).rejects.toMatchObject({ code: "sync_order" });
    }
    s = await session(p);
    const hello = { t: "hello", proto: 2, device: p.id, name: "", digest: "", lacks: 0, max_pack: 1 << 30, files: true };
    await expect(s.onFrame(T0, f("c", 1, json(hello)))).rejects.toMatchObject({ code: "sync_peer" });
    const out: Uint8Array[] = [];
    for (let fr = await s.poll(T0); fr; fr = await s.poll(T0)) out.push(fr);
    expect(JSON.parse(new TextDecoder().decode((out.at(-1) as Uint8Array).subarray(2)))).toEqual({ t: "bye", code: "sync_peer" });
  });

  it("a peer that erases during the session ends it before the erase is merged; the next session goes through", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(9);
    const { id, uid } = importRows(a.db, T0 - DAY, 3, T0);
    importRows(a.db, T0 - 5 * DAY, 90, T0);
    await syncPair(a, b, T0, r);
    a.db.exec("UPDATE observation SET value = 77 WHERE import_id = ?", [id]);
    const [sa, sb] = [await session(a), await session(b)];
    await pumpUntil(sa, sb, T0 + 1, r, () => wanting(sb));
    erase(a.db, id, { now: T0 + 1 });
    await pump(sa, sb, T0 + 1, r);
    expect(sb.status).toEqual({ state: "ended", code: "sync_changed" });
    expect((await inv(b)).imports.get(uid)?.status).toBe("done");
    expect(await syncPair(a, b, T0 + 2, r)).toEqual([UP, UP]);
  });

  it("a tombstone that deletes nothing here is taken mid-session", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(11);
    const { id, uid } = importRows(a.db, T0 - DAY, 3, T0);
    const [sa, sb] = [await session(a), await session(b)];
    await pumpUntil(sa, sb, T0, r, () => wanting(sb));
    erase(a.db, id, { now: T0 });
    await pump(sa, sb, T0, r);
    expect(sb.status.state).not.toBe("ended");
    expect((await inv(b)).imports.get(uid)?.status).toBe("erased");
  });

  it("a pack over the limit, short of its size, or a part nobody asked for ends the session", async () => {
    for (const [msg, body, code] of [
      [{ t: "pack", bytes: 3 * 2 ** 30, password: "x", imports: 1 }, 0, "sync_large"],
      [{ t: "pack", bytes: 10, password: "x", imports: 1 }, 5, "sync_frame"],
      [{ t: "pack", bytes: 10, password: "x", imports: 1, part: { uid: "junk" } }, 0, "sync_pack"],
    ] as const) {
      const [a, b] = [device(), device()];
      importRows(a.db, T0 - DAY, 3, T0);
      const [sa, sb] = [await session(a), await session(b)];
      await pumpUntil(sa, sb, T0, new Rng(10), () => wanting(sb));
      await sb.onFrame(T0, Uint8Array.from([0x63, 1, ...new TextEncoder().encode(JSON.stringify(msg))])).catch(() => {});
      if (body) await sb.onFrame(T0, Uint8Array.from([0x70, 1, ...new Uint8Array(body)])).catch(() => {});
      expect(sb.status).toEqual({ state: "ended", code });
      expect(b.state.resume).toEqual({});
    }
  });

  it("erasing here makes a cached import wanted again", async () => {
    const t = T0 - DAY;
    for (let seed = 0; seed < 40; seed++) {
      const [a, b] = [device(), device()];
      const r = new Rng(100 + seed);
      const { uid: x } = importRows(a.db, t, 1, T0);
      await syncPair(a, b, T0 + 1, r);
      const { id: y } = importRows(a.db, t, 1, T0 + 2);
      a.db.exec("UPDATE observation SET value = 99 WHERE import_id = ?", [y]);
      const [sa, sb] = [await session(a), await session(b)];
      const cached = () => a.state.skip.some((k) => k.what === `i ${x}`);
      await pumpUntil(sa, sb, T0 + 3, r, cached);
      const bHasY = Number(b.db.all<{ n: number }>("SELECT count(*) AS n FROM observation WHERE value = 99")[0]?.n);
      if (bHasY > 0 || !cached()) continue;
      erase(a.db, y, { now: T0 + 4 });
      for (let i = 0; i < 3; i++) await syncPair(a, b, T0 + 5 + i, r);
      expect(a.db.all<{ value: number }>("SELECT value FROM v_observation").map((v) => Number(v.value))).toEqual([50]);
      expect(await digest(a)).toBe(await digest(b));
      return;
    }
    throw new Error("no interleaving cached X before b got Y");
  });

  it("a stale resume cursor goes once its import is erased", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(14);
    const { id } = importRows(a.db, T0 - 3 * DAY, 450, T0);
    const [sa, sb] = [await session(a), await session(b)];
    for (let tries = 0; !Object.keys(b.state.resume).length; tries++) {
      expect(tries).toBeLessThan(10_000);
      await pump(sa, sb, T0, r, 1);
    }
    erase(a.db, id, { now: T0 + 1 });
    const [sa2, sb2] = [await session(a), await session(b)];
    await pump(sa2, sb2, T0 + 2, r);
    if (sb2.status.state === "asking") {
      await sb2.answer(T0 + 2, true);
      await pump(sa2, sb2, T0 + 2, r);
    }
    expect(await digest(a)).toBe(await digest(b));
    expect(b.state.resume).toEqual({});
  });

  it("a pack too large for the peer is split in half, or left out, never ending the session", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(12);
    for (let i = 0; i < 2; i++) importRows(a.db, T0 - (40 + 20 * i) * DAY, 20_000, T0, (k) => 1000 + k);
    const wide: Limits = { ...WEB_LIMITS, batchRows: 50_000 };
    const [sa, sb] = [await session(a, wide), await session(b, { ...wide, pack: 1024 * 1024 })];
    await pump(sa, sb, T0, r);
    expect(sa.isFinished && sb.isFinished).toBe(true);
    expect(sb.status.state).not.toBe("ended");
    expect(sa.report.oversize).toBeGreaterThan(0);
    expect(await digest(a)).toBe(await digest(b));
  }, 60_000);

  it("a peer that starts over ends the session quietly, and a new one fed its hello syncs", async () => {
    const [a, b] = [device(), device()];
    const r = new Rng(16);
    importRows(a.db, T0 - DAY, 300, T0);
    let [sa, sb] = [await session(a), await session(b)];
    await pumpUntil(sa, sb, T0, r, () => wanting(sb) && sa.transferring);
    sa = await session(a);
    const hello = (await sa.poll(T0)) as Uint8Array;
    await sb.onFrame(T0, hello);
    expect(sb.restarted && sb.isFinished, JSON.stringify(sb.status)).toBe(true);
    expect(await sb.poll(T0), "no bye: the peer's new session goes on").toBeNull();
    sb = await session(b);
    await sb.onFrame(T0, hello);
    await pump(sa, sb, T0, r);
    expect([sa.status, sb.status]).toEqual([UP, UP]);
    expect(await digest(a)).toBe(await digest(b));
  });

  it("a hello from another device in a session is still refused", async () => {
    const [a, b, c] = [device(), device(), device()];
    importRows(a.db, T0 - DAY, 3, T0);
    const [sa, sb, sc] = [await session(a), await session(b), await session(c)];
    await sb.onFrame(T0, (await sa.poll(T0)) as Uint8Array);
    await expect(sb.onFrame(T0, (await sc.poll(T0)) as Uint8Array)).rejects.toThrow();
    expect(sb.status).toEqual({ state: "ended", code: "sync_peer" });
  });

  it("waiting on a person isn't transferring", async () => {
    const [a, b] = [device(false), device()];
    const [sa, sb] = [await session(a), await session(b)];
    await pump(sa, sb, T0, new Rng(17));
    expect(sa.status.state).toBe("asking");
    expect(sa.transferring || sb.transferring).toBe(false);
  });
});

describe("LAN sync packs", () => {
  it("the desktop's sync pack unwraps at iter 1 and restores to the subset's import and correction lines", async () => {
    const H = join(import.meta.dirname, "fixtures", "sync");
    const v = JSON.parse(readFileSync(join(H, "vectors.json"), "utf8")) as {
      pack: { file: string; password: string; iter: number };
      subset: { wire: string };
    };
    const files = await collect(unpackExport([new Uint8Array(readFileSync(join(H, v.pack.file)))], v.pack.password));
    const d = device();
    const path = join(d.dir, "pack.db");
    writeFileSync(path, files.get("db.sqlite") as Uint8Array);
    mergeFrom(d.db, path, { now: 1_795_176_000_000 });
    const lines = (w: string) => w.split("\n").filter((l) => l.startsWith("i ") || l.startsWith("c "));
    expect(lines(inventoryText(await inv(d)))).toEqual(lines(v.subset.wire));
  });

  it("a pack can't erase rows an earlier pack of the session moved to an import shown done", () => {
    const [a, b] = [device(), device()];
    const old = "0190a000-0000-7000-8000-000000000001";
    const x = "0190a000-0000-7000-8000-000000000002";
    const imp = (d: Device, uid: string, v: number) => {
      const { importId } = begin(d.db, { connector: "whoop", externalId: "u1", name: "WHOOP" }, "t", null, { uid });
      write(
        d.db,
        importId,
        Array.from({ length: 30 }, (_, i) => ({ metric: RHR, start_ms: T0 - DAY + i * 60_000, tz_min: 480, value: v })),
      );
      finish(d.db, importId, { now: T0 });
      return importId;
    };
    imp(a, old, 60);
    imp(b, old, 60);
    const xid = imp(a, x, 70);
    const check = packCheck({ want: [old, x], shownErased: [], part: null });
    const f1 = join(a.dir, "p1.db");
    exportSubset(a.db, [x], false, f1);
    mergeFrom(b.db, f1, { now: T0, check });
    const rows = () => Number(b.db.all<{ n: number }>("SELECT count(*) AS n FROM v_observation")[0]?.n);
    expect(rows()).toBe(30);
    erase(a.db, xid, { now: T0 });
    const f2 = join(a.dir, "p2.db");
    exportSubset(a.db, [x], false, f2);
    expect(() => mergeFrom(b.db, f2, { now: T0, check })).toThrow(/sync_changed/);
    expect(rows()).toBe(30);
  });
});
