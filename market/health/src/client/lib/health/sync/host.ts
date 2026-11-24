/* pol: the LAN sync session's host on the page (session.ts): the database worker exports and merges, the page
   wraps and unwraps packs (iter = 1, as the desktop's: lan-sync §6.5) and keeps the sync state and the synced
   settings in the sealed scratch (sync-store.ts). The web keeps no files yet: its packs carry none, and the files
   in a peer's pack are not kept. */

import type { MergeReport } from "../db/merge.ts";
import type { Cursor } from "../db/subset.ts";
import { type Inventory, type Settings, type SettingsApplied, type SyncState, settingLines } from "../db/sync.ts";
import type { Job, PackCheck } from "../db/sync-pack.ts";
import { collect, packExport, unpackExport } from "../export/pack.ts";
import type { SessionHost } from "./session.ts";

type Maybe<T> = T | Promise<T>;

/** The database worker's sync handlers (db/handlers.ts), over its RPC or called directly */
export interface SyncDb {
  syncInventory(a: { settings: string[] }): Maybe<Inventory>;
  syncJoinable(): Maybe<number>;
  syncImportStatus(a: { uid: string }): Maybe<string | null>;
  syncExport(a: { job: Job; batchRows: number }): Maybe<{ bytes: Uint8Array; next: Cursor | null }>;
  syncMerge(a: { bytes: Uint8Array; check: PackCheck }): Maybe<MergeReport>;
}

/** What sync keeps outside the database (sync-store.ts) */
export interface SyncKept {
  state(): Promise<SyncState>;
  save(s: SyncState): Promise<void>;
  settings(): Promise<Settings>;
  apply(incoming: Settings): Promise<SettingsApplied>;
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const enc = new TextEncoder();

export function createSessionHost(d: { deviceId: string; db: SyncDb; kept: SyncKept; random?: (n: number) => Uint8Array }): SessionHost {
  const random = d.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  return {
    deviceId: d.deviceId,
    inventory: async () => d.db.syncInventory({ settings: settingLines(await d.kept.settings()) }),
    joinable: async () => d.db.syncJoinable(),
    importStatus: async (uid) => d.db.syncImportStatus({ uid }),
    hasBlob: async () => false,
    loadState: () => d.kept.state(),
    saveState: (s) => d.kept.save(s),
    settings: () => d.kept.settings(),
    applySettings: (s) => d.kept.apply(s),
    async makePack(job, batchRows, now) {
      const { bytes, next } = await d.db.syncExport({ job, batchRows });
      const password = hex(random(32));
      const manifest = enc.encode(JSON.stringify({ fmt: "zu-health-backup", v: 1, at: now }));
      const parts: Uint8Array[] = [];
      for await (const c of packExport(
        [
          { name: "db.sqlite", data: bytes, store: true },
          { name: "manifest.json", data: manifest },
        ],
        password,
        { iter: 1 },
      ))
        parts.push(c);
      const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      return { bytes: out, password, next };
    },
    async takePack(bytes, password, check) {
      const files = await collect(unpackExport([bytes], password));
      const db = files.get("db.sqlite");
      if (!db) throw Object.assign(new Error("a pack without a database"), { code: "backup_db" });
      const m = files.get("manifest.json");
      let fmt: unknown;
      try {
        fmt = m ? (JSON.parse(new TextDecoder().decode(m)) as { fmt?: unknown }).fmt : undefined;
      } catch {
        fmt = undefined;
      }
      if (fmt !== "zu-health-backup") throw Object.assign(new Error("unknown backup format"), { code: "backup_manifest" });
      return { merge: await d.db.syncMerge({ bytes: db, check }), restoredBlobs: 0 };
    },
  };
}
