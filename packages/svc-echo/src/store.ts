import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Live, readLive } from "@pol/boot/config";
import type { EchoProviderId } from "@pol/contract/svc/echo";
import { StateFile } from "@pol/svc-kit";
import type { NormalizedCandidate } from "./normalize.ts";

export interface EchoHostSettings {
  readonly perEvent: number;
  readonly perMonth: number;
}

export interface EchoJobChannelState {
  readonly id: string;
  readonly status: "queued" | "running" | "done" | "skipped" | "failed";
  readonly found: number;
  readonly why?: string;
}

export interface EchoJobRecord {
  readonly event: string;
  readonly state: "running" | "judging" | "done" | "stopped" | "failed";
  readonly at: number;
  readonly finishedAt?: number;
  readonly calls: number;
  readonly maxCalls: number;
  readonly found: number;
  readonly kept: number;
  readonly unsure: number;
  readonly excluded: number;
  readonly error?: string;
  readonly channels: readonly EchoJobChannelState[];
  readonly items: readonly NormalizedCandidate[];
}

export interface EchoCityStateData {
  readonly settings: EchoHostSettings;
  readonly usage: Readonly<Record<string, number>>;
  readonly invalidProviders: Readonly<Record<string, boolean>>;
  readonly jobs: Readonly<Record<string, EchoJobRecord>>;
}

export interface EchoAccountCursor {
  readonly sinceAt: number;
  readonly lastFetchedAt: number;
  readonly sourceId?: string;
}

export interface SyncProgress {
  readonly attempted: number;
  readonly refreshed: number;
  readonly historyAttempted: number;
  readonly untilMs: number;
  readonly cursor: string;
  readonly trail?: readonly string[];
  readonly count?: number;
  readonly coverage?: string;
  readonly fallback?: string;
  readonly retryAt?: number;
  readonly paidAt?: number;
  readonly incomplete?: boolean;
}

function decodeProgress(handle: string, cursor: string) {
  if (!handle.startsWith("ins:") || !cursor.startsWith("ig1:")) return { cursor };
  try {
    const data: unknown = JSON.parse(cursor.slice(4));
    if (Array.isArray(data) && data.length > 0 && data.length <= 33 && data.every((v) => typeof v === "string" && v.length <= 4096))
      return { cursor: String(data[0]), trail: data.slice(1) as string[] };
  } catch {}
  return { cursor: "" };
}

interface FollowerPoint {
  readonly at: number;
  readonly count: number;
}

const MAX_FOLLOWER_SAMPLES = 540;
const FOLLOWER_WINDOW_MS = 90 * 86_400_000;
const validTime = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
const followerHandle = (handle: string) => handle.trim().replace(/^@/, "").toLowerCase();

export interface EchoStateStore {
  recordFollowers(target: string, pf: string, handle: string, point: FollowerPoint & { readonly sourceId?: string }): void;
  followerHistory(target: string, pf: string, handle: string, now: number): FollowerPoint[];
  syncProgress(target: string, handle: string): SyncProgress;
  saveSyncProgress(target: string, handle: string, progress: SyncProgress): void;
  read(): EchoCityStateData;
  writeSettings(settings: EchoHostSettings): EchoHostSettings;
  addUsage(month: string, calls: number): number;
  usageOf(month: string): number;
  markProviderInvalid(provider: EchoProviderId, invalid: boolean): void;
  isProviderInvalid(provider: EchoProviderId): boolean;
  putJob(job: EchoJobRecord): void;
  getJob(event: string): EchoJobRecord | undefined;
  getCursor?(accountKey: string): EchoAccountCursor | undefined;
  putCursor?(accountKey: string, cursor: EchoAccountCursor): void;
  putStaging?(targetId: string, items: readonly NormalizedCandidate[], at: number): void;
  getStaging?(targetId: string): readonly NormalizedCandidate[];
}

const DEFAULT_SETTINGS: EchoHostSettings = { perEvent: 40, perMonth: 400 };

function safeCitySlug(city: string): string {
  return city.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function safeCityFile(city: string): string {
  return `${safeCitySlug(city)}.json`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function fileEchoStateStore(
  root: string,
  city: string,
  defaults: { readonly perEvent: Live<number>; readonly perMonth: Live<number> } = DEFAULT_SETTINGS,
  warn?: (message: string) => void,
): EchoStateStore {
  const currentDefaults = (): EchoHostSettings => ({
    perEvent: readLive(defaults.perEvent),
    perMonth: readLive(defaults.perMonth),
  });
  const readState = (v: unknown): EchoCityStateData | undefined => {
    if (!isObject(v)) return undefined;
    const parsed = v as Partial<EchoCityStateData>;
    const def = currentDefaults();
    return {
      settings: {
        perEvent:
          typeof parsed.settings?.perEvent === "number" && parsed.settings.perEvent >= 1
            ? Math.min(500, Math.round(parsed.settings.perEvent))
            : def.perEvent,
        perMonth:
          typeof parsed.settings?.perMonth === "number" && parsed.settings.perMonth >= 1
            ? Math.min(50_000, Math.round(parsed.settings.perMonth))
            : def.perMonth,
      },
      usage: parsed.usage && typeof parsed.usage === "object" ? parsed.usage : {},
      invalidProviders: parsed.invalidProviders && typeof parsed.invalidProviders === "object" ? parsed.invalidProviders : {},
      jobs: parsed.jobs && typeof parsed.jobs === "object" ? parsed.jobs : {},
    };
  };
  const echoDir = join(root, "echo");
  const file = new StateFile<EchoCityStateData>(join(echoDir, safeCityFile(city)), {
    read: readState,
    empty: () => ({ settings: currentDefaults(), usage: {}, invalidProviders: {}, jobs: {} }),
    ...(warn ? { warn } : {}),
  });
  const load = (): EchoCityStateData => file.load();
  const save = (next: EchoCityStateData): void => file.save(next);

  let db: DatabaseSync | undefined;
  const openDb = (): DatabaseSync | undefined => {
    if (db) return db;
    try {
      mkdirSync(echoDir, { recursive: true });
      const opened = new DatabaseSync(join(echoDir, `${safeCitySlug(city)}-graph.sqlite`));
      opened.exec(`
        CREATE TABLE IF NOT EXISTS cursors (
          account_key TEXT PRIMARY KEY,
          since_at INTEGER NOT NULL,
          last_fetched_at INTEGER NOT NULL,
          source_id TEXT
        );
        CREATE TABLE IF NOT EXISTS x_sync (
          target TEXT NOT NULL, handle TEXT NOT NULL,
          attempted INTEGER NOT NULL, refreshed INTEGER NOT NULL, history_attempted INTEGER NOT NULL,
          until_ms INTEGER NOT NULL, cursor TEXT NOT NULL, PRIMARY KEY (target, handle)
        );
        CREATE TABLE IF NOT EXISTS follower_samples (
          target TEXT NOT NULL, platform TEXT NOT NULL, handle TEXT NOT NULL,
          at INTEGER NOT NULL, count INTEGER NOT NULL, source_id TEXT,
          PRIMARY KEY (target, platform, handle, at)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS staging (
          target_id TEXT NOT NULL,
          item_key TEXT NOT NULL,
          payload TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (target_id, item_key)
        );
      `);
      const columns = new Set(
        opened
          .prepare("PRAGMA table_info(x_sync)")
          .all()
          .map((r) => r.name),
      );
      for (const [column, type] of Object.entries({
        last_count: "INTEGER",
        coverage: "TEXT",
        fallback: "TEXT",
        retry_at: "INTEGER",
        paid_at: "INTEGER",
        incomplete: "INTEGER",
      })) {
        if (!columns.has(column)) opened.exec(`ALTER TABLE x_sync ADD COLUMN ${column} ${type}`);
      }
      db = opened;
      return opened;
    } catch (err) {
      warn?.(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  };

  return {
    read: load,
    writeSettings(settings) {
      const clean: EchoHostSettings = {
        perEvent: Math.max(1, Math.min(500, Math.round(settings.perEvent))),
        perMonth: Math.max(1, Math.min(50_000, Math.round(settings.perMonth))),
      };
      save({ ...load(), settings: clean });
      return clean;
    },
    addUsage(month, calls) {
      const cur = load();
      const nextCalls = (cur.usage[month] ?? 0) + Math.max(0, Math.round(calls));
      save({ ...cur, usage: { ...cur.usage, [month]: nextCalls } });
      return nextCalls;
    },
    usageOf(month) {
      return load().usage[month] ?? 0;
    },
    markProviderInvalid(provider, invalid) {
      const cur = load();
      const next = { ...cur.invalidProviders };
      if (invalid) next[provider] = true;
      else delete next[provider];
      save({ ...cur, invalidProviders: next });
    },
    isProviderInvalid(provider) {
      return load().invalidProviders[provider] === true;
    },
    putJob(job) {
      const cur = load();
      const entries = Object.entries({ ...cur.jobs, [job.event]: job })
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, 60);
      save({ ...cur, jobs: Object.fromEntries(entries) });
    },
    getJob(event) {
      return load().jobs[event];
    },
    getCursor(accountKey) {
      const conn = openDb();
      if (!conn) return undefined;
      const row = conn
        .prepare("SELECT since_at, last_fetched_at, source_id FROM cursors WHERE account_key = ?")
        .get(accountKey.trim().toLowerCase()) as
        | { since_at?: number | bigint; last_fetched_at?: number | bigint; source_id?: string | null }
        | undefined;
      if (!row || row.since_at === undefined || row.last_fetched_at === undefined) return undefined;
      return {
        sinceAt: Number(row.since_at),
        lastFetchedAt: Number(row.last_fetched_at),
        ...(typeof row.source_id === "string" && row.source_id ? { sourceId: row.source_id } : {}),
      };
    },
    putCursor(accountKey, cursor) {
      const conn = openDb();
      if (!conn) return;
      const cleanKey = accountKey.trim().toLowerCase();
      const prev = this.getCursor?.(cleanKey);
      const sinceAt = Math.max(prev?.sinceAt ?? 0, Math.round(cursor.sinceAt));
      const sourceId = cursor.sourceId ?? prev?.sourceId ?? null;
      conn
        .prepare(
          `INSERT INTO cursors (account_key, since_at, last_fetched_at, source_id)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(account_key) DO UPDATE SET
             since_at = excluded.since_at,
             last_fetched_at = excluded.last_fetched_at,
             source_id = COALESCE(excluded.source_id, cursors.source_id)`,
        )
        .run(cleanKey, sinceAt, Math.round(cursor.lastFetchedAt), sourceId);
    },
    recordFollowers(target, pf, handle, { at, count, sourceId }) {
      const name = followerHandle(handle);
      if (!target || !pf || !name || !validTime(at) || !Number.isSafeInteger(count) || count < 0) return;
      if (sourceId !== undefined && !/^[1-9]\d{0,31}$/.test(sourceId)) return;
      const db = openDb();
      if (!db) throw new Error("Echo follower storage unavailable");
      const account = [target, pf, name];
      db.exec("BEGIN IMMEDIATE");
      try {
        const latest = db
          .prepare("SELECT at, source_id FROM follower_samples WHERE target=? AND platform=? AND handle=? ORDER BY at DESC LIMIT 1")
          .get(...account);
        if (!latest || at > Number(latest.at)) {
          const priorId = typeof latest?.source_id === "string" ? latest.source_id : undefined;
          const changed = sourceId && priorId && sourceId !== priorId;
          db.prepare("DELETE FROM follower_samples WHERE target=? AND platform=? AND handle=? AND at<?").run(
            ...account,
            changed ? at : at - FOLLOWER_WINDOW_MS,
          );
          db.prepare("INSERT INTO follower_samples (target,platform,handle,at,count,source_id) VALUES (?,?,?,?,?,?)").run(
            ...account,
            at,
            count,
            sourceId ?? priorId ?? null,
          );
          db.prepare(`DELETE FROM follower_samples WHERE target=? AND platform=? AND handle=? AND at<=(
            SELECT at FROM follower_samples WHERE target=? AND platform=? AND handle=? ORDER BY at DESC LIMIT 1 OFFSET ?
          )`).run(...account, ...account, MAX_FOLLOWER_SAMPLES);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    followerHistory(target, pf, handle, now) {
      if (!validTime(now)) return [];
      const db = openDb();
      if (!db) return [];
      return db
        .prepare("SELECT at, count FROM follower_samples WHERE target=? AND platform=? AND handle=? AND at BETWEEN ? AND ? ORDER BY at")
        .all(target, pf, followerHandle(handle), now - FOLLOWER_WINDOW_MS, now)
        .map((row) => ({ at: Number(row.at), count: Number(row.count) }));
    },
    syncProgress(target, handle) {
      const db = openDb();
      if (!db) throw new Error("Echo progress storage unavailable");
      const row = db.prepare("SELECT * FROM x_sync WHERE target=? AND handle=?").get(target, handle);
      return {
        attempted: Number(row?.attempted ?? 0),
        refreshed: Number(row?.refreshed ?? 0),
        historyAttempted: Number(row?.history_attempted ?? 0),
        untilMs: Number(row?.until_ms ?? 0),
        ...decodeProgress(handle, String(row?.cursor ?? "")),
        ...(typeof row?.last_count === "number" ? { count: row.last_count } : {}),
        ...(typeof row?.coverage === "string" ? { coverage: row.coverage } : {}),
        ...(typeof row?.fallback === "string" ? { fallback: row.fallback } : {}),
        retryAt: Number(row?.retry_at ?? 0),
        paidAt: Number(row?.paid_at ?? 0),
        incomplete: row?.incomplete === 1,
      };
    },
    saveSyncProgress(target, handle, p) {
      const db = openDb();
      if (!db) throw new Error("Echo progress storage unavailable");
      db.prepare(
        "INSERT OR REPLACE INTO x_sync (target,handle,attempted,refreshed,history_attempted,until_ms,cursor,last_count,coverage,fallback,retry_at,paid_at,incomplete) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        target,
        handle,
        p.attempted,
        p.refreshed,
        p.historyAttempted,
        p.untilMs,
        handle.startsWith("ins:") && p.trail?.length ? `ig1:${JSON.stringify([p.cursor, ...p.trail])}` : p.cursor,
        p.count ?? null,
        p.coverage ?? null,
        p.fallback ?? null,
        p.retryAt ?? 0,
        p.paidAt ?? 0,
        p.incomplete ? 1 : 0,
      );
    },
    putStaging(targetId, items, at) {
      const conn = openDb();
      if (!conn) return;
      const stmt = conn.prepare(
        `INSERT INTO staging (target_id, item_key, payload, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(target_id, item_key) DO UPDATE SET
           payload = excluded.payload,
           updated_at = excluded.updated_at`,
      );
      for (const it of items.slice(0, 100)) {
        stmt.run(targetId, it.key, JSON.stringify(it), Math.round(at));
      }
    },
    getStaging(targetId) {
      const conn = openDb();
      if (!conn) return [];
      const rows = conn.prepare("SELECT payload FROM staging WHERE target_id = ? ORDER BY updated_at DESC LIMIT 100").all(targetId) as {
        payload?: string;
      }[];
      const out: NormalizedCandidate[] = [];
      for (const r of rows) {
        if (typeof r.payload !== "string") continue;
        try {
          const parsed = JSON.parse(r.payload) as NormalizedCandidate;
          if (parsed && typeof parsed.key === "string" && typeof parsed.url === "string") out.push(parsed);
        } catch {}
      }
      return out;
    },
  };
}
