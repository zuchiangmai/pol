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

export interface EchoStoredSnap {
  readonly at: number;
  readonly n?: readonly (readonly [string, number])[];
  readonly views?: number;
  readonly floor?: boolean;
  readonly gone?: boolean;
}

export interface EchoStoredMention {
  readonly target: string;
  readonly targets?: readonly string[];
  readonly key: string;
  readonly url: string;
  readonly pf: string;
  readonly kind?: "post" | "quote" | "reply" | "repost";
  readonly via: "hand" | "search" | "post" | "backlink";
  readonly by: string;
  readonly updatedAt: number;
  readonly at?: number;
  readonly author?: string;
  readonly authorId?: string;
  readonly role?: "own" | "org" | "person";
  readonly title?: string;
  readonly quote?: string;
  readonly q?: string;
  readonly ai?: "y" | "u" | "n";
  readonly stance?: "support" | "extend" | "critique" | "question";
  readonly step?: string;
  readonly topic?: string;
  readonly replyTo?: string;
  readonly workRef?: string;
  readonly event?: string;
  readonly from?: readonly string[];
  readonly snaps?: readonly EchoStoredSnap[];
}

export interface EchoStoredDraftStep {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly desc?: string;
}

export interface EchoStoredDraftViewpoint {
  readonly id: string;
  readonly stance: "support" | "extend" | "critique" | "question";
  readonly title: string;
  readonly desc?: string;
}

export interface EchoStoredDraft {
  readonly target: string;
  readonly updatedAt: number;
  readonly steps?: readonly EchoStoredDraftStep[];
  readonly viewpoints?: readonly EchoStoredDraftViewpoint[];
}

function decodeProgress(accountKey: string, cursor: string) {
  if (!accountKey.startsWith("ins:") || !cursor.startsWith("ig1:")) return { cursor };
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
const MAX_STORED_SNAPS = 12;
const SNAP_COALESCE_MS = 10 * 60_000;
const validTime = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
const followerHandle = (handle: string) => handle.trim().replace(/^@+/, "").toLowerCase();

export function normalizeFollowerAccountKey(pf: string, handle: string): string {
  const cleanPf = pf.trim().toLowerCase();
  const cleanHandle = followerHandle(handle);
  return cleanPf && cleanHandle ? `${cleanPf}:${cleanHandle}` : "";
}

export function normalizeSyncAccountKey(handle: string): string {
  const trimmed = handle.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("ins:")) return `ins:${followerHandle(trimmed.slice(4))}`;
  if (lower.startsWith("wx:")) return `wx:${followerHandle(trimmed.slice(3))}`;
  if (lower.startsWith("x:")) return `x:${followerHandle(trimmed.slice(2))}`;
  const clean = followerHandle(trimmed);
  return clean ? `x:${clean}` : "";
}

export function mergeStoredSnaps(existing: readonly EchoStoredSnap[], incoming: readonly EchoStoredSnap[]): EchoStoredSnap[] {
  let list = [...existing];
  for (const fresh of incoming) {
    if (!Number.isFinite(fresh.at) || fresh.at <= 0) continue;
    const cleanFresh: EchoStoredSnap = {
      at: Math.round(fresh.at),
      ...(fresh.n && fresh.n.length > 0 ? { n: fresh.n.map(([k, v]) => [k, Math.round(v)] as const) } : {}),
      ...(fresh.views !== undefined ? { views: Math.round(fresh.views) } : {}),
      ...(fresh.floor ? { floor: true } : {}),
      ...(fresh.gone ? { gone: true } : {}),
    };
    const last = list.at(-1);
    if (
      last &&
      Math.abs(cleanFresh.at - last.at) < SNAP_COALESCE_MS &&
      Boolean(last.gone) === Boolean(cleanFresh.gone) &&
      (cleanFresh.at >= last.at || (last.views === undefined) === (cleanFresh.views === undefined))
    ) {
      const mergedN = new Map(last.n);
      for (const [kind, count] of cleanFresh.n ?? []) mergedN.set(kind, count);
      const keepFloor = Boolean(
        cleanFresh.floor ||
          (last.floor && ((cleanFresh.views === undefined && last.views !== undefined) || mergedN.size > (cleanFresh.n?.length ?? 0))),
      );
      list[list.length - 1] = {
        at: Math.max(last.at, cleanFresh.at),
        ...(mergedN.size > 0 ? { n: [...mergedN] } : {}),
        ...(cleanFresh.views !== undefined ? { views: cleanFresh.views } : last.views !== undefined ? { views: last.views } : {}),
        ...(keepFloor ? { floor: true } : {}),
        ...(cleanFresh.gone ? { gone: true } : {}),
      };
    } else {
      list.push(cleanFresh);
    }
    list.sort((a, b) => a.at - b.at);
    if (list.length > MAX_STORED_SNAPS) {
      list = [list[0] as EchoStoredSnap, ...list.slice(-(MAX_STORED_SNAPS - 1))];
    }
  }
  return list;
}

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
  upsertMention(mention: EchoStoredMention): EchoStoredMention;
  getMention(target: string, key: string): EchoStoredMention | undefined;
  findMentionByKey(key: string): EchoStoredMention | undefined;
  listMentions(target?: string): EchoStoredMention[];
  putDraft(draft: EchoStoredDraft): void;
  getDraft(target: string): EchoStoredDraft | undefined;
  listDrafts(): EchoStoredDraft[];
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  revision?(): number;
}

const DEFAULT_SETTINGS: EchoHostSettings = { perEvent: 40, perMonth: 400 };

function safeCitySlug(city: string): string {
  return city.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function safeCityFile(city: string): string {
  return `${safeCitySlug(city)}.json`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isStoredMention(v: Record<string, unknown>): v is Record<string, unknown> & EchoStoredMention {
  return (
    typeof v.target === "string" &&
    typeof v.key === "string" &&
    typeof v.url === "string" &&
    typeof v.pf === "string" &&
    typeof v.via === "string" &&
    typeof v.by === "string" &&
    typeof v.updatedAt === "number"
  );
}

function parseMentionPayload(raw: string): EchoStoredMention | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || !isStoredMention(parsed)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function isStoredDraft(v: Record<string, unknown>): v is Record<string, unknown> & EchoStoredDraft {
  return typeof v.target === "string" && typeof v.updatedAt === "number";
}

function parseDraftPayload(raw: string): EchoStoredDraft | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || !isStoredDraft(parsed)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function tableExists(conn: DatabaseSync, name: string): boolean {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
  return typeof row?.name === "string";
}

function migrateLegacyTables(conn: DatabaseSync): void {
  const done = conn.prepare("SELECT value FROM meta WHERE key = 'migrated_global_accounts'").get() as { value?: string } | undefined;
  if (done?.value === "1") return;
  conn.exec("BEGIN IMMEDIATE");
  try {
    if (tableExists(conn, "x_sync")) {
      const cols = new Set(
        conn
          .prepare("PRAGMA table_info(x_sync)")
          .all()
          .map((r) => String(r.name)),
      );
      const selectCols = [
        "handle",
        "attempted",
        "refreshed",
        "history_attempted",
        "until_ms",
        "cursor",
        cols.has("last_count") ? "last_count" : "NULL AS last_count",
        cols.has("coverage") ? "coverage" : "NULL AS coverage",
        cols.has("fallback") ? "fallback" : "NULL AS fallback",
        cols.has("retry_at") ? "retry_at" : "0 AS retry_at",
        cols.has("paid_at") ? "paid_at" : "0 AS paid_at",
        cols.has("incomplete") ? "incomplete" : "0 AS incomplete",
      ].join(", ");
      const rows = conn
        .prepare(`SELECT ${selectCols} FROM x_sync ORDER BY refreshed DESC, attempted DESC, history_attempted DESC`)
        .all() as Record<string, unknown>[];
      const insertSync = conn.prepare(
        `INSERT OR IGNORE INTO account_sync
         (account_key, attempted, refreshed, history_attempted, until_ms, cursor, last_count, coverage, fallback, retry_at, paid_at, incomplete)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of rows) {
        const key = normalizeSyncAccountKey(String(r.handle ?? ""));
        if (!key) continue;
        insertSync.run(
          key,
          Number(r.attempted ?? 0),
          Number(r.refreshed ?? 0),
          Number(r.history_attempted ?? 0),
          Number(r.until_ms ?? 0),
          String(r.cursor ?? ""),
          typeof r.last_count === "number" ? r.last_count : null,
          typeof r.coverage === "string" ? r.coverage : null,
          typeof r.fallback === "string" ? r.fallback : null,
          Number(r.retry_at ?? 0),
          Number(r.paid_at ?? 0),
          Number(r.incomplete ?? 0),
        );
      }
    }
    if (tableExists(conn, "follower_samples")) {
      const rows = conn.prepare("SELECT platform, handle, at, count, source_id FROM follower_samples ORDER BY at ASC").all() as Record<
        string,
        unknown
      >[];
      const insertFollower = conn.prepare(
        "INSERT OR IGNORE INTO account_followers (account_key, at, count, source_id) VALUES (?, ?, ?, ?)",
      );
      for (const r of rows) {
        const key = normalizeFollowerAccountKey(String(r.platform ?? ""), String(r.handle ?? ""));
        const at = Number(r.at ?? 0);
        const count = Number(r.count ?? -1);
        if (!key || !validTime(at) || !Number.isSafeInteger(count) || count < 0) continue;
        insertFollower.run(key, at, count, typeof r.source_id === "string" ? r.source_id : null);
      }
    }
    conn.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_global_accounts', '1')").run();
    conn.exec("COMMIT");
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
}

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
  let rev = 1;
  const load = (): EchoCityStateData => file.load();
  const save = (next: EchoCityStateData): void => {
    file.save(next);
    rev += 1;
  };

  let db: DatabaseSync | undefined;
  const openDb = (): DatabaseSync | undefined => {
    if (db) return db;
    try {
      mkdirSync(echoDir, { recursive: true });
      const opened = new DatabaseSync(join(echoDir, `${safeCitySlug(city)}-graph.sqlite`));
      opened.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cursors (
          account_key TEXT PRIMARY KEY,
          since_at INTEGER NOT NULL,
          last_fetched_at INTEGER NOT NULL,
          source_id TEXT
        );
        CREATE TABLE IF NOT EXISTS account_sync (
          account_key TEXT PRIMARY KEY,
          attempted INTEGER NOT NULL,
          refreshed INTEGER NOT NULL,
          history_attempted INTEGER NOT NULL,
          until_ms INTEGER NOT NULL,
          cursor TEXT NOT NULL,
          last_count INTEGER,
          coverage TEXT,
          fallback TEXT,
          retry_at INTEGER,
          paid_at INTEGER,
          incomplete INTEGER
        );
        CREATE TABLE IF NOT EXISTS account_followers (
          account_key TEXT NOT NULL,
          at INTEGER NOT NULL,
          count INTEGER NOT NULL,
          source_id TEXT,
          PRIMARY KEY (account_key, at)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS mentions (
          target TEXT NOT NULL,
          item_key TEXT NOT NULL,
          payload TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (target, item_key)
        );
        CREATE INDEX IF NOT EXISTS idx_mentions_target ON mentions(target);
        CREATE INDEX IF NOT EXISTS idx_mentions_key ON mentions(item_key);
        CREATE TABLE IF NOT EXISTS drafts (
          target TEXT PRIMARY KEY,
          payload TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS staging (
          target_id TEXT NOT NULL,
          item_key TEXT NOT NULL,
          payload TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (target_id, item_key)
        );
      `);
      migrateLegacyTables(opened);
      db = opened;
      return opened;
    } catch (err) {
      warn?.(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  };

  return {
    revision: () => rev,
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
      rev += 1;
    },
    recordFollowers(_target, pf, handle, { at, count, sourceId }) {
      const accountKey = normalizeFollowerAccountKey(pf, handle);
      if (!accountKey || !validTime(at) || !Number.isSafeInteger(count) || count < 0) return;
      if (sourceId !== undefined && !/^[1-9]\d{0,31}$/.test(sourceId)) return;
      const conn = openDb();
      if (!conn) throw new Error("Echo follower storage unavailable");
      conn.exec("BEGIN IMMEDIATE");
      try {
        const latest = conn
          .prepare("SELECT at, source_id FROM account_followers WHERE account_key=? ORDER BY at DESC LIMIT 1")
          .get(accountKey);
        if (!latest || at > Number(latest.at)) {
          const priorId = typeof latest?.source_id === "string" ? latest.source_id : undefined;
          const changed = sourceId && priorId && sourceId !== priorId;
          conn
            .prepare("DELETE FROM account_followers WHERE account_key=? AND at<?")
            .run(accountKey, changed ? at : at - FOLLOWER_WINDOW_MS);
          conn
            .prepare("INSERT INTO account_followers (account_key, at, count, source_id) VALUES (?, ?, ?, ?)")
            .run(accountKey, at, count, sourceId ?? priorId ?? null);
          conn
            .prepare(`DELETE FROM account_followers WHERE account_key=? AND at<=(
              SELECT at FROM account_followers WHERE account_key=? ORDER BY at DESC LIMIT 1 OFFSET ?
            )`)
            .run(accountKey, accountKey, MAX_FOLLOWER_SAMPLES);
        }
        conn.exec("COMMIT");
        rev += 1;
      } catch (error) {
        conn.exec("ROLLBACK");
        throw error;
      }
    },
    followerHistory(_target, pf, handle, now) {
      if (!validTime(now)) return [];
      const accountKey = normalizeFollowerAccountKey(pf, handle);
      if (!accountKey) return [];
      const conn = openDb();
      if (!conn) return [];
      return conn
        .prepare("SELECT at, count FROM account_followers WHERE account_key=? AND at BETWEEN ? AND ? ORDER BY at")
        .all(accountKey, now - FOLLOWER_WINDOW_MS, now)
        .map((row) => ({ at: Number(row.at), count: Number(row.count) }));
    },
    syncProgress(_target, handle) {
      const conn = openDb();
      if (!conn) throw new Error("Echo progress storage unavailable");
      const accountKey = normalizeSyncAccountKey(handle);
      const row = accountKey ? conn.prepare("SELECT * FROM account_sync WHERE account_key=?").get(accountKey) : undefined;
      return {
        attempted: Number(row?.attempted ?? 0),
        refreshed: Number(row?.refreshed ?? 0),
        historyAttempted: Number(row?.history_attempted ?? 0),
        untilMs: Number(row?.until_ms ?? 0),
        ...decodeProgress(accountKey, String(row?.cursor ?? "")),
        ...(typeof row?.last_count === "number" ? { count: row.last_count } : {}),
        ...(typeof row?.coverage === "string" ? { coverage: row.coverage } : {}),
        ...(typeof row?.fallback === "string" ? { fallback: row.fallback } : {}),
        retryAt: Number(row?.retry_at ?? 0),
        paidAt: Number(row?.paid_at ?? 0),
        incomplete: row?.incomplete === 1,
      };
    },
    saveSyncProgress(_target, handle, p) {
      const conn = openDb();
      if (!conn) throw new Error("Echo progress storage unavailable");
      const accountKey = normalizeSyncAccountKey(handle);
      if (!accountKey) return;
      conn
        .prepare(
          `INSERT OR REPLACE INTO account_sync
           (account_key, attempted, refreshed, history_attempted, until_ms, cursor, last_count, coverage, fallback, retry_at, paid_at, incomplete)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          accountKey,
          p.attempted,
          p.refreshed,
          p.historyAttempted,
          p.untilMs,
          accountKey.startsWith("ins:") && p.trail?.length ? `ig1:${JSON.stringify([p.cursor, ...p.trail])}` : p.cursor,
          p.count ?? null,
          p.coverage ?? null,
          p.fallback ?? null,
          p.retryAt ?? 0,
          p.paidAt ?? 0,
          p.incomplete ? 1 : 0,
        );
      rev += 1;
    },
    upsertMention(incoming) {
      const conn = openDb();
      if (!conn) throw new Error("Echo mention storage unavailable");
      const prev = this.getMention(incoming.target, incoming.key);
      const mergedTargets = [
        ...new Set([...(prev?.targets ?? []), ...(prev?.target ? [prev.target] : []), ...(incoming.targets ?? []), incoming.target]),
      ].slice(0, 32);
      const mergedSnaps = mergeStoredSnaps(prev?.snaps ?? [], incoming.snaps ?? []);
      const merged: EchoStoredMention = {
        ...prev,
        ...incoming,
        target: incoming.target,
        targets: mergedTargets,
        key: incoming.key,
        url: incoming.url || prev?.url || "",
        pf: incoming.pf || prev?.pf || "web",
        via: incoming.via ?? prev?.via ?? "search",
        by: incoming.by || prev?.by || city,
        updatedAt: Math.max(prev?.updatedAt ?? 0, Math.round(incoming.updatedAt)),
        ...(incoming.at !== undefined ? { at: Math.round(incoming.at) } : prev?.at !== undefined ? { at: prev.at } : {}),
        ...(incoming.author ? { author: incoming.author } : prev?.author ? { author: prev.author } : {}),
        ...(incoming.authorId ? { authorId: incoming.authorId } : prev?.authorId ? { authorId: prev.authorId } : {}),
        ...(incoming.role ? { role: incoming.role } : prev?.role ? { role: prev.role } : {}),
        ...(incoming.title ? { title: incoming.title } : prev?.title ? { title: prev.title } : {}),
        ...(incoming.quote ? { quote: incoming.quote } : prev?.quote ? { quote: prev.quote } : {}),
        ...(incoming.q ? { q: incoming.q } : prev?.q ? { q: prev.q } : {}),
        ...(incoming.ai ? { ai: incoming.ai } : prev?.ai ? { ai: prev.ai } : {}),
        ...(incoming.stance ? { stance: incoming.stance } : prev?.stance ? { stance: prev.stance } : {}),
        ...(incoming.step ? { step: incoming.step } : prev?.step ? { step: prev.step } : {}),
        ...(incoming.topic ? { topic: incoming.topic } : prev?.topic ? { topic: prev.topic } : {}),
        ...(incoming.replyTo ? { replyTo: incoming.replyTo } : prev?.replyTo ? { replyTo: prev.replyTo } : {}),
        ...(incoming.workRef ? { workRef: incoming.workRef } : prev?.workRef ? { workRef: prev.workRef } : {}),
        ...(incoming.event ? { event: incoming.event } : prev?.event ? { event: prev.event } : {}),
        ...(incoming.from ? { from: incoming.from } : prev?.from ? { from: prev.from } : {}),
        ...(mergedSnaps.length > 0 ? { snaps: mergedSnaps } : {}),
      };
      conn
        .prepare(
          `INSERT INTO mentions (target, item_key, payload, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(target, item_key) DO UPDATE SET
             payload = excluded.payload,
             updated_at = excluded.updated_at`,
        )
        .run(merged.target, merged.key, JSON.stringify(merged), merged.updatedAt);
      rev += 1;
      return merged;
    },
    getMention(target, key) {
      const conn = openDb();
      if (!conn) return undefined;
      const row = conn.prepare("SELECT payload FROM mentions WHERE target=? AND item_key=?").get(target, key) as
        | { payload?: string }
        | undefined;
      return typeof row?.payload === "string" ? parseMentionPayload(row.payload) : undefined;
    },
    findMentionByKey(key) {
      const conn = openDb();
      if (!conn) return undefined;
      const row = conn.prepare("SELECT payload FROM mentions WHERE item_key=? ORDER BY updated_at DESC LIMIT 1").get(key) as
        | { payload?: string }
        | undefined;
      return typeof row?.payload === "string" ? parseMentionPayload(row.payload) : undefined;
    },
    listMentions(target) {
      const conn = openDb();
      if (!conn) return [];
      const rows = (
        target
          ? conn.prepare("SELECT payload FROM mentions WHERE target=? ORDER BY updated_at DESC").all(target)
          : conn.prepare("SELECT payload FROM mentions ORDER BY updated_at DESC").all()
      ) as { payload?: string }[];
      const out: EchoStoredMention[] = [];
      for (const r of rows) {
        if (typeof r.payload !== "string") continue;
        const parsed = parseMentionPayload(r.payload);
        if (parsed) out.push(parsed);
      }
      return out;
    },
    putDraft(draft) {
      const conn = openDb();
      if (!conn) throw new Error("Echo draft storage unavailable");
      const clean: EchoStoredDraft = {
        target: draft.target,
        updatedAt: Math.round(draft.updatedAt),
        ...(draft.steps && draft.steps.length > 0 ? { steps: draft.steps } : {}),
        ...(draft.viewpoints && draft.viewpoints.length > 0 ? { viewpoints: draft.viewpoints } : {}),
      };
      conn
        .prepare(
          `INSERT INTO drafts (target, payload, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(target) DO UPDATE SET
             payload = excluded.payload,
             updated_at = excluded.updated_at`,
        )
        .run(clean.target, JSON.stringify(clean), clean.updatedAt);
      rev += 1;
    },
    getDraft(target) {
      const conn = openDb();
      if (!conn) return undefined;
      const row = conn.prepare("SELECT payload FROM drafts WHERE target=?").get(target) as { payload?: string } | undefined;
      return typeof row?.payload === "string" ? parseDraftPayload(row.payload) : undefined;
    },
    listDrafts() {
      const conn = openDb();
      if (!conn) return [];
      const rows = conn.prepare("SELECT payload FROM drafts ORDER BY updated_at DESC").all() as { payload?: string }[];
      const out: EchoStoredDraft[] = [];
      for (const r of rows) {
        if (typeof r.payload !== "string") continue;
        const parsed = parseDraftPayload(r.payload);
        if (parsed) out.push(parsed);
      }
      return out;
    },
    getMeta(key) {
      const conn = openDb();
      if (!conn) return undefined;
      const row = conn.prepare("SELECT value FROM meta WHERE key=?").get(key) as { value?: string } | undefined;
      return typeof row?.value === "string" ? row.value : undefined;
    },
    setMeta(key, value) {
      const conn = openDb();
      if (!conn) return;
      conn.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
      rev += 1;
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
      rev += 1;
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
