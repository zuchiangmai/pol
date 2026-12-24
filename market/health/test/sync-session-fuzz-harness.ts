import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect } from "vitest";
import { createHandlers, type PlainFiles } from "../src/client/db/handlers.ts";
import { erase } from "../src/client/lib/health/db/erase.ts";
import {
  applySettings,
  defaultSyncState,
  type Inventory,
  inventoryText,
  type Settings,
  type SettingsHere,
  type SyncState,
} from "../src/client/lib/health/db/sync.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { createSessionHost } from "../src/client/lib/health/sync/host.ts";
import { type Limits, Session, WEB_LIMITS } from "../src/client/lib/health/sync/session.ts";
import { uuidv7 } from "../src/client/lib/health/uuidv7.ts";
import { rebuildAllDaily } from "./rebuild-daily.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

export const T0 = Math.floor(Date.now() / 1000) * 1000;
export const RHR = "loinc:40443-4";
export const DAY = 86_400_000;

export class Rng {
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

export interface Device {
  name: string;
  db: NodeDb;
  id: string;
  state: SyncState;
  kept: SettingsHere;
  dir: string;
  h: ReturnType<typeof createHandlers>;
}

export function createDevicePool(): (joined?: boolean) => Device {
  const root = mkdtempSync(join(tmpdir(), "pol-sync-fuzz-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  let made = 0;
  return (joined = true): Device => {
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
  };
}

export function host(d: Device): ReturnType<typeof createSessionHost> {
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
const digest = async (d: Device): Promise<string> => inventoryText(await inv(d));

export async function runConvergenceSeed(makeDevice: (joined?: boolean) => Device, seed: number): Promise<void> {
  const step = (d: Device, r: Rng, now: number): void => {
    const k = r.below(4);
    if (k === 0)
      d.h.enterManual({
        entries: [{ metric: "loinc:29463-7", value: 60 + r.below(5), unit: "kg", at: { ms: T0 - r.below(3) * 3_600_000, tz_min: 480 } }],
      });
    else if (k === 1) importRows(d.db, T0 - 2 * DAY + r.below(3) * 3_600_000, 1 + r.below(6), now, () => 40 + r.below(5));
    else if (k === 2) {
      const ids = d.db.all<{ id: number }>("SELECT id FROM import WHERE status = 'done' ORDER BY id");
      const pick = ids[r.below(Math.max(1, ids.length))];
      if (pick) erase(d.db, Number(pick.id), { now });
    } else d.h.enterManual({ entries: [{ metric: RHR, value: 55 + r.below(3), at: { ms: T0 - DAY + r.below(4) * 60_000, tz_min: 480 } }] });
  };
  const dump = (d: Device): string =>
    JSON.stringify([
      d.db.all(
        "SELECT m.code, o.start_ms, o.value, i.uid FROM v_observation o JOIN metric m ON m.id = o.metric_id JOIN import i ON i.id = o.import_id ORDER BY 1, 2",
      ),
      d.db.all("SELECT uid, status FROM import WHERE status <> 'running' ORDER BY uid"),
    ]);
  const dailyText = (d: Device): string => JSON.stringify(d.db.all("SELECT * FROM daily ORDER BY 1, 2, 3, 4"));

  const devs = [makeDevice(), makeDevice(), makeDevice()];
  const r = new Rng(seed * 7919 + 1);
  let now = T0;
  const limits: Limits = { ...WEB_LIMITS, batchRows: 3 };
  const once = async (x: number, y: number, cut?: number, mid?: number): Promise<void> => {
    const [dx, dy] = [devs[x] as Device, devs[y] as Device];
    const [sx, sy] = [await Session.start(host(dx), "x", null, limits), await Session.start(host(dy), "y", null, limits)];
    let moved = 0;
    for (;;) {
      let idle = true;
      const first = r.below(2);
      for (const side of [first, 1 - first]) {
        for (let k = 0; k < 1 + r.below(3); k++) {
          const [from, to] = side === 0 ? [sx, sy] : [sy, sx];
          const f = await from.poll(now);
          if (!f) break;
          idle = false;
          moved++;
          await to.onFrame(now, f).catch(() => {});
          if (mid === moved) step(dx, r, now);
          if (cut === moved) return;
        }
      }
      for (const s of [sx, sy])
        if (s.status.state === "asking") {
          await s.answer(now, true);
          idle = false;
        }
      if (idle) {
        expect(sx.isFinished && sy.isFinished, `stuck: ${JSON.stringify([sx.status, sy.status])}`).toBe(true);
        for (const s of [sx, sy]) {
          const changed = mid !== undefined && s.status.state === "ended" && s.status.code === "sync_changed";
          expect(changed || s.status.state !== "ended", `seed ${seed}: ${JSON.stringify(s.status)}`).toBe(true);
        }
        return;
      }
    }
  };
  for (let i = 0; i < 30; i++) {
    now += 1000;
    step(devs[r.below(3)] as Device, r, now);
    if (r.below(3) === 0) {
      const [x, y] = [r.below(3), r.below(3)];
      if (x !== y) await once(x, y, r.below(3) === 0 ? 1 + r.below(40) : undefined, r.below(3) === 0 ? 1 + r.below(20) : undefined);
    }
  }
  for (let rounds = 0; ; rounds++) {
    const ds = await Promise.all(devs.map(digest));
    if (ds.every((x) => x === ds[0])) break;
    if (rounds >= 8) {
      const lines = await Promise.all(devs.map(async (d) => new Set(inventoryText(await inv(d)).split("\n"))));
      const diff = lines.map((l, i) => [...l].filter((x) => !(lines[(i + 1) % 3] as Set<string>).has(x)));
      throw new Error(`seed ${seed}: no convergence after 8 rounds: ${JSON.stringify(diff, null, 1)}`);
    }
    for (const [x, y] of [
      [0, 1],
      [1, 2],
      [0, 2],
      [2, 1],
    ] as const) {
      now += 1000;
      await once(x, y);
    }
  }
  for (const [x, y] of [
    [0, 1],
    [1, 2],
    [0, 2],
  ] as const) {
    now += 1000;
    await once(x, y);
  }
  const first = dump(devs[0] as Device);
  for (const [i, d] of devs.entries()) {
    expect(dump(d), `seed ${seed}: device ${i} differs`).toBe(first);
    const before = dailyText(d);
    rebuildAllDaily(d.db);
    expect(dailyText(d), `seed ${seed}: device ${i}'s daily`).toBe(before);
    expect(d.state.skip, `seed ${seed}: device ${i} cached`).toEqual([]);
    expect(d.state.resume, `seed ${seed}: device ${i} kept a cursor`).toEqual({});
  }
}
