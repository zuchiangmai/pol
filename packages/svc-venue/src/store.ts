import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TakePart } from "@pol/app-kit/kinds";
import { isStrayLine } from "./language.ts";

export type VenueReelSttState = "pending" | "running" | "done" | "failed" | "duplicate_backup";
export type VenueWindowStatus = "transcribing" | "holding_break" | "settled" | "quality_hold" | "unlinked_draft" | "duplicate_backup";
export type VenueTranslationKind = "caption" | "article";

export interface StoredVenueReel {
  readonly reelRef: string;
  readonly byDid: string;
  readonly reelKey: string;
  readonly recordCid: string;
  readonly billingCity?: string;
  readonly payer?: string;
  readonly spaceRef: string;
  readonly spaceName: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly state: "recording" | "sealed";
  readonly parts: readonly TakePart[];
  readonly spoken: readonly string[];
  readonly shown: readonly string[];
  readonly terms: readonly string[];
  readonly blobsReady: boolean;
  readonly sttState: VenueReelSttState;
  readonly lastError?: string;
  readonly updatedAtMs: number;
}

export interface StoredVenueUtterance {
  readonly id: number;
  readonly reelRef: string;
  readonly spaceRef: string;
  readonly wallStartMs: number;
  readonly wallEndMs: number;
  readonly speaker: string;
  readonly lang: string;
  readonly text: string;
  readonly assignedWindowId?: string;
}

export interface NewVenueUtterance {
  readonly wallStartMs: number;
  readonly wallEndMs: number;
  readonly speaker: string;
  readonly lang: string;
  readonly text: string;
}

export interface StoredVenueWindow {
  readonly windowId: string;
  readonly spaceRef: string;
  readonly spaceName: string;
  readonly fromMs: number;
  readonly toMs: number;
  readonly status: VenueWindowStatus;
  readonly replayCheck?: string;
  readonly holdUntilMs?: number;
  readonly eventRef?: string;
  readonly confidence: number;
  readonly title: string;
  readonly takeKey?: string;
  readonly deckKey?: string;
  readonly noteKey?: string;
  readonly partIndex: number;
  readonly reelRefs: readonly string[];
  readonly photoCids: readonly string[];
  readonly updatedAtMs: number;
}

export interface StoredArchiveEdition {
  readonly targetKey: string;
  readonly lang: string;
  readonly sourceHash: string;
  readonly fileCid: string;
  readonly updatedAtMs: number;
}

export interface StoredSlideConflict {
  readonly eventRef: string;
  readonly takeRef: string;
  readonly slideRefs: readonly string[];
  readonly updatedAtMs: number;
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function cleanStringList(raw: readonly unknown[] | undefined, maxLen: number, maxItems: number): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function mapReelRow(row: Record<string, unknown>): StoredVenueReel {
  const lastError = typeof row.last_error === "string" && row.last_error !== "" ? row.last_error : undefined;
  return {
    reelRef: String(row.reel_ref ?? ""),
    byDid: String(row.by_did ?? ""),
    reelKey: String(row.reel_key ?? ""),
    recordCid: String(row.record_cid ?? ""),
    ...(typeof row.billing_city === "string" ? { billingCity: row.billing_city } : {}),
    ...(typeof row.payer_did === "string" ? { payer: row.payer_did } : {}),
    spaceRef: String(row.space_ref ?? ""),
    spaceName: String(row.space_name ?? ""),
    startMs: Number(row.start_ms ?? 0),
    endMs: Number(row.end_ms ?? 0),
    state: row.state === "sealed" ? "sealed" : "recording",
    parts: parseJsonArray<TakePart>(row.parts_json),
    spoken: cleanStringList(parseJsonArray<unknown>(row.spoken_json), 40, 20),
    shown: cleanStringList(parseJsonArray<unknown>(row.shown_json), 40, 20),
    terms: cleanStringList(parseJsonArray<unknown>(row.terms_json), 120, 200),
    blobsReady: Number(row.blobs_ready ?? 0) === 1,
    sttState:
      row.stt_state === "running" || row.stt_state === "done" || row.stt_state === "failed" || row.stt_state === "duplicate_backup"
        ? row.stt_state
        : "pending",
    ...(lastError !== undefined ? { lastError } : {}),
    updatedAtMs: Number(row.updated_at_ms ?? 0),
  };
}

function mapUtteranceRow(row: Record<string, unknown>): StoredVenueUtterance {
  const assigned = typeof row.assigned_window_id === "string" && row.assigned_window_id !== "" ? row.assigned_window_id : undefined;
  return {
    id: Number(row.id ?? 0),
    reelRef: String(row.reel_ref ?? ""),
    spaceRef: String(row.space_ref ?? ""),
    wallStartMs: Number(row.wall_start_ms ?? 0),
    wallEndMs: Number(row.wall_end_ms ?? 0),
    speaker: String(row.speaker ?? "1"),
    lang: String(row.lang ?? ""),
    text: String(row.text ?? ""),
    ...(assigned !== undefined ? { assignedWindowId: assigned } : {}),
  };
}

function mapWindowRow(row: Record<string, unknown>): StoredVenueWindow {
  const holdUntilMs = typeof row.hold_until_ms === "number" ? row.hold_until_ms : undefined;
  const eventRef = typeof row.event_ref === "string" && row.event_ref !== "" ? row.event_ref : undefined;
  const takeKey = typeof row.take_key === "string" && row.take_key !== "" ? row.take_key : undefined;
  const deckKey = typeof row.deck_key === "string" && row.deck_key !== "" ? row.deck_key : undefined;
  const noteKey = typeof row.note_key === "string" && row.note_key !== "" ? row.note_key : undefined;
  const rawStatus = row.status;
  const status: VenueWindowStatus =
    rawStatus === "quality_hold" ||
    rawStatus === "holding_break" ||
    rawStatus === "settled" ||
    rawStatus === "unlinked_draft" ||
    rawStatus === "duplicate_backup"
      ? rawStatus
      : "transcribing";
  return {
    windowId: String(row.window_id ?? ""),
    spaceRef: String(row.space_ref ?? ""),
    spaceName: String(row.space_name ?? ""),
    fromMs: Number(row.from_ms ?? 0),
    toMs: Number(row.to_ms ?? 0),
    status,
    ...(typeof row.replay_check === "string" ? { replayCheck: row.replay_check } : {}),
    ...(holdUntilMs !== undefined ? { holdUntilMs } : {}),
    ...(eventRef !== undefined ? { eventRef } : {}),
    confidence: Number(row.confidence ?? 0),
    title: String(row.title ?? ""),
    ...(takeKey !== undefined ? { takeKey } : {}),
    ...(deckKey !== undefined ? { deckKey } : {}),
    ...(noteKey !== undefined ? { noteKey } : {}),
    partIndex: Math.max(1, Number(row.part_index ?? 1)),
    reelRefs: parseJsonArray<string>(row.reel_refs_json),
    photoCids: parseJsonArray<string>(row.photo_cids_json),
    updatedAtMs: Number(row.updated_at_ms ?? 0),
  };
}

export class VenueStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(filePath: string) {
    mkdirSync(dirname(filePath), { recursive: true });
    this.db = new DatabaseSync(filePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS venue_reels (
        reel_ref TEXT PRIMARY KEY,
        by_did TEXT NOT NULL,
        reel_key TEXT NOT NULL,
        record_cid TEXT NOT NULL,
        billing_city TEXT,
        payer_did TEXT,
        space_ref TEXT NOT NULL,
        space_name TEXT NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        state TEXT NOT NULL,
        parts_json TEXT NOT NULL,
        spoken_json TEXT NOT NULL DEFAULT '[]',
        shown_json TEXT NOT NULL DEFAULT '[]',
        terms_json TEXT NOT NULL DEFAULT '[]',
        blobs_ready INTEGER NOT NULL,
        stt_state TEXT NOT NULL,
        last_error TEXT,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_venue_reels_space_time ON venue_reels (space_ref, start_ms);
      CREATE INDEX IF NOT EXISTS idx_venue_reels_stt ON venue_reels (stt_state, blobs_ready);

      CREATE TABLE IF NOT EXISTS venue_answers (
        task TEXT NOT NULL,
        step TEXT NOT NULL,
        answer TEXT NOT NULL,
        PRIMARY KEY (task, step)
      );

      CREATE TABLE IF NOT EXISTS venue_split_steps (
        task TEXT NOT NULL,
        step TEXT NOT NULL,
        PRIMARY KEY (task, step)
      );

      CREATE TABLE IF NOT EXISTS venue_utterances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reel_ref TEXT NOT NULL,
        space_ref TEXT NOT NULL,
        wall_start_ms INTEGER NOT NULL,
        wall_end_ms INTEGER NOT NULL,
        speaker TEXT NOT NULL,
        lang TEXT NOT NULL,
        text TEXT NOT NULL,
        assigned_window_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_venue_utterances_space_time ON venue_utterances (space_ref, wall_start_ms);
      CREATE INDEX IF NOT EXISTS idx_venue_utterances_reel ON venue_utterances (reel_ref);
      CREATE INDEX IF NOT EXISTS idx_venue_utterances_win ON venue_utterances (assigned_window_id);

      CREATE TABLE IF NOT EXISTS venue_windows (
        window_id TEXT PRIMARY KEY,
        space_ref TEXT NOT NULL,
        space_name TEXT NOT NULL,
        from_ms INTEGER NOT NULL,
        to_ms INTEGER NOT NULL,
        status TEXT NOT NULL,
        hold_until_ms INTEGER,
        event_ref TEXT,
        confidence REAL NOT NULL DEFAULT 0,
        title TEXT NOT NULL DEFAULT '',
        take_key TEXT,
        deck_key TEXT,
        note_key TEXT,
        part_index INTEGER NOT NULL DEFAULT 1,
        reel_refs_json TEXT NOT NULL DEFAULT '[]',
        photo_cids_json TEXT NOT NULL DEFAULT '[]',
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_venue_windows_space_time ON venue_windows (space_ref, from_ms);
      CREATE INDEX IF NOT EXISTS idx_venue_windows_status ON venue_windows (status);
      CREATE INDEX IF NOT EXISTS idx_venue_held_events ON venue_windows (event_ref, updated_at_ms) WHERE status = 'quality_hold';

      CREATE TABLE IF NOT EXISTS venue_archive_editions (
        target_key TEXT NOT NULL,
        lang TEXT NOT NULL,
        source_hash TEXT NOT NULL,
        file_cid TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (target_key, lang)
      );

      CREATE TABLE IF NOT EXISTS venue_translations (
        city TEXT NOT NULL,
        kind TEXT NOT NULL,
        lang TEXT NOT NULL,
        source_hash TEXT NOT NULL,
        translated TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (city, kind, lang, source_hash)
      );

      CREATE TABLE IF NOT EXISTS venue_board (
        city TEXT PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS venue_managed_captions (city TEXT PRIMARY KEY);

      CREATE TABLE IF NOT EXISTS venue_managed_transcripts (city TEXT PRIMARY KEY);

      CREATE TABLE IF NOT EXISTS venue_slide_conflicts (
        event_ref TEXT PRIMARY KEY,
        take_ref TEXT NOT NULL,
        slide_refs_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
    `);
    this.ensureVenueReelColumns();
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('venue_windows') WHERE name = 'replay_check'").get()) {
      this.db.exec("ALTER TABLE venue_windows ADD COLUMN replay_check TEXT");
    }
  }

  private ensureVenueReelColumns(): void {
    const cols = this.db.prepare("PRAGMA table_info(venue_reels)").all() as Record<string, unknown>[];
    const existing = new Set(cols.map((c) => String(c.name ?? "")));
    if (!existing.has("billing_city")) this.db.exec("ALTER TABLE venue_reels ADD COLUMN billing_city TEXT");
    if (!existing.has("payer_did")) this.db.exec("ALTER TABLE venue_reels ADD COLUMN payer_did TEXT");
    for (const col of ["spoken_json", "shown_json", "terms_json"] as const) {
      if (!existing.has(col)) {
        this.db.exec(`ALTER TABLE venue_reels ADD COLUMN ${col} TEXT NOT NULL DEFAULT '[]'`);
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  getChatAnswer(task: string, step: string): string | undefined {
    const row = this.db.prepare("SELECT answer FROM venue_answers WHERE task = ? AND step = ?").get(task, step);
    return typeof row?.answer === "string" ? row.answer : undefined;
  }

  saveChatAnswer(task: string, step: string, answer: string): void {
    this.db.prepare("INSERT INTO venue_answers(task, step, answer) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(task, step, answer);
  }

  isStepSplit(task: string, step: string): boolean {
    return this.db.prepare("SELECT 1 FROM venue_split_steps WHERE task = ? AND step = ?").get(task, step) !== undefined;
  }

  markStepSplit(task: string, step: string): void {
    this.db.prepare("INSERT INTO venue_split_steps(task, step) VALUES (?, ?) ON CONFLICT DO NOTHING").run(task, step);
  }

  getReel(reelRef: string): StoredVenueReel | undefined {
    const row = this.db.prepare("SELECT * FROM venue_reels WHERE reel_ref = ?").get(reelRef) as Record<string, unknown> | undefined;
    return row ? mapReelRow(row) : undefined;
  }

  upsertReel(input: {
    readonly reelRef: string;
    readonly byDid: string;
    readonly reelKey: string;
    readonly recordCid: string;
    readonly billingCity?: string;
    readonly payer?: string;
    readonly spaceRef: string;
    readonly spaceName: string;
    readonly startMs: number;
    readonly endMs: number;
    readonly state: "recording" | "sealed";
    readonly parts: readonly TakePart[];
    readonly spoken?: readonly string[];
    readonly shown?: readonly string[];
    readonly terms?: readonly string[];
    readonly blobsReady: boolean;
    readonly sttState?: VenueReelSttState;
    readonly updatedAtMs: number;
  }): StoredVenueReel {
    const existing = this.getReel(input.reelRef);
    const nextStt: VenueReelSttState =
      input.sttState ??
      (existing && (existing.sttState === "done" || existing.sttState === "running" || existing.sttState === "duplicate_backup")
        ? existing.sttState
        : "pending");
    const spoken = input.spoken !== undefined ? cleanStringList(input.spoken, 40, 20) : (existing?.spoken ?? []);
    const shown = input.shown !== undefined ? cleanStringList(input.shown, 40, 20) : (existing?.shown ?? []);
    const terms = input.terms !== undefined ? cleanStringList(input.terms, 120, 200) : (existing?.terms ?? []);
    const strippedParts = input.parts.map((p) => ({
      n: p.n,
      file: p.file,
      size: p.size,
      t0: p.t0,
      dur: p.dur,
      mime: p.mime,
      lv: p.lv,
    }));
    this.db
      .prepare(
        `INSERT INTO venue_reels (
          reel_ref, by_did, reel_key, record_cid, space_ref, space_name,
          start_ms, end_ms, state, parts_json, spoken_json, shown_json, terms_json,
          blobs_ready, stt_state, last_error, updated_at_ms, billing_city, payer_did
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(reel_ref) DO UPDATE SET
          record_cid = excluded.record_cid,
          space_ref = excluded.space_ref,
          space_name = excluded.space_name,
          start_ms = excluded.start_ms,
          end_ms = excluded.end_ms,
          state = excluded.state,
          parts_json = excluded.parts_json,
          spoken_json = excluded.spoken_json,
          shown_json = excluded.shown_json,
          terms_json = excluded.terms_json,
          blobs_ready = excluded.blobs_ready,
          stt_state = excluded.stt_state,
          updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        input.reelRef,
        input.byDid,
        input.reelKey,
        input.recordCid,
        input.spaceRef,
        input.spaceName,
        input.startMs,
        input.endMs,
        input.state,
        JSON.stringify(strippedParts),
        JSON.stringify(spoken),
        JSON.stringify(shown),
        JSON.stringify(terms),
        input.blobsReady ? 1 : 0,
        nextStt,
        existing?.lastError ?? null,
        input.updatedAtMs,
        input.billingCity ?? null,
        input.payer ?? null,
      );
    const saved = this.getReel(input.reelRef);
    if (!saved) throw new Error(`Failed to persist venue reel ${input.reelRef}.`);
    return saved;
  }

  markReelBlobsReady(reelRef: string, ready: boolean, nowMs: number): void {
    this.db.prepare("UPDATE venue_reels SET blobs_ready = ?, updated_at_ms = ? WHERE reel_ref = ?").run(ready ? 1 : 0, nowMs, reelRef);
  }

  markReelSttState(reelRef: string, sttState: VenueReelSttState, nowMs: number, lastError?: string): void {
    this.db
      .prepare("UPDATE venue_reels SET stt_state = ?, last_error = ?, updated_at_ms = ? WHERE reel_ref = ?")
      .run(sttState, lastError ?? null, nowMs, reelRef);
  }

  listReelsWaitingOnBlobs(): StoredVenueReel[] {
    const rows = this.db.prepare("SELECT * FROM venue_reels WHERE blobs_ready = 0 ORDER BY start_ms ASC").all() as Record<
      string,
      unknown
    >[];
    return rows.map(mapReelRow);
  }

  listReadySealedPendingReels(): StoredVenueReel[] {
    const rows = this.db
      .prepare("SELECT * FROM venue_reels WHERE state = 'sealed' AND blobs_ready = 1 AND stt_state = 'pending' ORDER BY start_ms ASC")
      .all() as Record<string, unknown>[];
    return rows.map(mapReelRow);
  }

  listSpaceReels(spaceRef: string): StoredVenueReel[] {
    const rows = this.db
      .prepare("SELECT * FROM venue_reels WHERE space_ref = ? ORDER BY start_ms ASC, reel_ref ASC")
      .all(spaceRef) as Record<string, unknown>[];
    return rows.map(mapReelRow);
  }

  hasActiveRecordingInSpace(spaceRef: string, cityDid?: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM venue_reels WHERE space_ref = ? AND state = 'recording'
        AND (? IS NULL OR (billing_city = ? AND payer_did <> '')) LIMIT 1`)
      .get(spaceRef, cityDid ?? null, cityDid ?? null);
    return row !== undefined;
  }

  hasTranscribedOrPendingReelInSpace(spaceRef: string, cityDid?: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM venue_reels WHERE space_ref = ? AND state = 'sealed' AND stt_state IN ('pending', 'running')
        AND (? IS NULL OR (billing_city = ? AND payer_did <> '')) LIMIT 1`)
      .get(spaceRef, cityDid ?? null, cityDid ?? null);
    return row !== undefined;
  }

  hasAudioInSpaceRange(spaceRef: string, spaceName: string, fromMs: number, toMs: number): boolean {
    const rows = this.db
      .prepare("SELECT space_ref, space_name FROM venue_reels WHERE end_ms > ? AND start_ms < ? AND stt_state != 'duplicate_backup'")
      .all(fromMs, toMs) as Record<string, unknown>[];
    const targetName = spaceName.trim().toLowerCase();
    for (const r of rows) {
      const sRef = String(r.space_ref ?? "");
      const sName = String(r.space_name ?? "")
        .trim()
        .toLowerCase();
      if (spaceRef !== "" && (sRef === spaceRef || sRef.endsWith(`~${spaceRef}`) || spaceRef.endsWith(`~${sRef}`))) {
        return true;
      }
      if (targetName !== "" && sName !== "" && sName === targetName) {
        return true;
      }
    }
    return false;
  }

  replaceReelUtterances(reelRef: string, spaceRef: string, utterances: readonly NewVenueUtterance[]): StoredVenueUtterance[] {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM venue_utterances WHERE reel_ref = ?").run(reelRef);
      const ins = this.db.prepare(
        `INSERT INTO venue_utterances (
          reel_ref, space_ref, wall_start_ms, wall_end_ms, speaker, lang, text, assigned_window_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      );
      for (const u of utterances) {
        ins.run(reelRef, spaceRef, u.wallStartMs, u.wallEndMs, u.speaker, u.lang, u.text);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return this.listReelUtterances(reelRef);
  }

  deleteReelUtterances(reelRef: string): void {
    this.db.prepare("DELETE FROM venue_utterances WHERE reel_ref = ?").run(reelRef);
  }

  listReelUtterances(reelRef: string): StoredVenueUtterance[] {
    const rows = this.db
      .prepare("SELECT * FROM venue_utterances WHERE reel_ref = ? ORDER BY wall_start_ms ASC, id ASC")
      .all(reelRef) as Record<string, unknown>[];
    return rows.map(mapUtteranceRow);
  }

  listUnassignedSpaceUtterances(spaceRef: string): StoredVenueUtterance[] {
    const rows = this.db
      .prepare(
        `SELECT u.* FROM venue_utterances u
         JOIN venue_reels r ON r.reel_ref = u.reel_ref
         WHERE u.space_ref = ? AND u.assigned_window_id IS NULL AND r.stt_state = 'done'
         ORDER BY u.wall_start_ms ASC, u.id ASC`,
      )
      .all(spaceRef) as Record<string, unknown>[];
    return rows.map(mapUtteranceRow);
  }

  listWindowUtterances(windowId: string): StoredVenueUtterance[] {
    const rows = this.db
      .prepare("SELECT * FROM venue_utterances WHERE assigned_window_id = ? ORDER BY wall_start_ms ASC, id ASC")
      .all(windowId) as Record<string, unknown>[];
    return rows.map(mapUtteranceRow);
  }

  assignUtterancesToWindow(utteranceIds: readonly number[], windowId: string | null): void {
    if (utteranceIds.length === 0) return;
    this.db.exec("BEGIN");
    try {
      const stmt = this.db.prepare("UPDATE venue_utterances SET assigned_window_id = ? WHERE id = ?");
      for (const id of utteranceIds) {
        stmt.run(windowId, id);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  deleteWindow(windowId: string): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE venue_utterances SET assigned_window_id = NULL WHERE assigned_window_id = ?").run(windowId);
      this.db.prepare("DELETE FROM venue_windows WHERE window_id = ?").run(windowId);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  getWindow(windowId: string): StoredVenueWindow | undefined {
    const row = this.db.prepare("SELECT * FROM venue_windows WHERE window_id = ?").get(windowId) as Record<string, unknown> | undefined;
    return row ? mapWindowRow(row) : undefined;
  }

  upsertWindow(win: StoredVenueWindow): void {
    this.db
      .prepare(
        `INSERT INTO venue_windows (
          window_id, space_ref, space_name, from_ms, to_ms, status, hold_until_ms,
          event_ref, confidence, title, take_key, deck_key, note_key, part_index,
          reel_refs_json, photo_cids_json, updated_at_ms, replay_check
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(window_id) DO UPDATE SET
          space_ref = excluded.space_ref,
          space_name = excluded.space_name,
          from_ms = excluded.from_ms,
          to_ms = excluded.to_ms,
          status = excluded.status,
          hold_until_ms = excluded.hold_until_ms,
          event_ref = excluded.event_ref,
          confidence = excluded.confidence,
          title = excluded.title,
          take_key = excluded.take_key,
          deck_key = excluded.deck_key,
          note_key = excluded.note_key,
          part_index = excluded.part_index,
          reel_refs_json = excluded.reel_refs_json,
          photo_cids_json = excluded.photo_cids_json,
          replay_check = excluded.replay_check,
          updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        win.windowId,
        win.spaceRef,
        win.spaceName,
        win.fromMs,
        win.toMs,
        win.status,
        win.holdUntilMs ?? null,
        win.eventRef ?? null,
        win.confidence,
        win.title,
        win.takeKey ?? null,
        win.deckKey ?? null,
        win.noteKey ?? null,
        win.partIndex,
        JSON.stringify(win.reelRefs),
        JSON.stringify(win.photoCids),
        win.updatedAtMs,
        win.replayCheck ?? null,
      );
  }

  heldReplays(events: readonly string[]) {
    if (!events.length) return [];
    return this.db
      .prepare(
        `SELECT event_ref, reel_refs_json, updated_at_ms FROM venue_windows
         WHERE status = 'quality_hold' AND event_ref IN (SELECT value FROM json_each(?))
         ORDER BY updated_at_ms DESC`,
      )
      .all(JSON.stringify(events))
      .map((row) => ({
        event: String(row.event_ref),
        refs: parseJsonArray<string>(row.reel_refs_json),
        updatedAt: Number(row.updated_at_ms),
      }));
  }

  listWindowsByStatus(status: VenueWindowStatus): StoredVenueWindow[] {
    const rows = this.db.prepare("SELECT * FROM venue_windows WHERE status = ? ORDER BY from_ms ASC").all(status) as Record<
      string,
      unknown
    >[];
    return rows.map(mapWindowRow);
  }

  listSpaceWindows(spaceRef: string): StoredVenueWindow[] {
    const rows = this.db
      .prepare("SELECT * FROM venue_windows WHERE space_ref = ? ORDER BY from_ms ASC, window_id ASC")
      .all(spaceRef) as Record<string, unknown>[];
    return rows.map(mapWindowRow);
  }

  listAllWindows(): StoredVenueWindow[] {
    const rows = this.db.prepare("SELECT * FROM venue_windows ORDER BY from_ms ASC, window_id ASC").all() as Record<string, unknown>[];
    return rows.map(mapWindowRow);
  }

  getArchiveEdition(targetKey: string, lang: string): StoredArchiveEdition | undefined {
    const row = this.db.prepare("SELECT * FROM venue_archive_editions WHERE target_key = ? AND lang = ?").get(targetKey, lang) as
      | Record<string, unknown>
      | undefined;
    if (!row) return undefined;
    return {
      targetKey: String(row.target_key ?? ""),
      lang: String(row.lang ?? ""),
      sourceHash: String(row.source_hash ?? ""),
      fileCid: String(row.file_cid ?? ""),
      updatedAtMs: Number(row.updated_at_ms ?? 0),
    };
  }

  saveArchiveEdition(targetKey: string, lang: string, sourceHash: string, fileCid: string, updatedAtMs: number): void {
    this.db
      .prepare(
        `INSERT INTO venue_archive_editions (target_key, lang, source_hash, file_cid, updated_at_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(target_key, lang) DO UPDATE SET
           source_hash = excluded.source_hash,
           file_cid = excluded.file_cid,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(targetKey, lang, sourceHash, fileCid, updatedAtMs);
  }

  getTranslations(city: string, kind: VenueTranslationKind, lang: string, sourceHashes: readonly string[]): Map<string, string> {
    const out = new Map<string, string>();
    if (sourceHashes.length === 0) return out;
    const unique = [...new Set(sourceHashes)];
    const rows = this.db
      .prepare(
        `SELECT source_hash, translated FROM venue_translations
         WHERE city = ? AND kind = ? AND lang = ?
           AND source_hash IN (SELECT value FROM json_each(?))`,
      )
      .all(city, kind, lang, JSON.stringify(unique));
    for (const row of rows) {
      if (
        typeof row.source_hash === "string" &&
        typeof row.translated === "string" &&
        row.translated.trim() !== "" &&
        !isStrayLine(row.translated, lang)
      ) {
        out.set(row.source_hash, row.translated);
      }
    }
    return out;
  }

  saveTranslations(
    city: string,
    kind: VenueTranslationKind,
    lang: string,
    entries: readonly { readonly sourceHash: string; readonly translated: string }[],
    updatedAtMs: number,
  ): void {
    if (entries.length === 0) return;
    this.db.exec("BEGIN");
    try {
      const stmt = this.db.prepare(
        `INSERT INTO venue_translations (city, kind, lang, source_hash, translated, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(city, kind, lang, source_hash) DO UPDATE SET
           translated = excluded.translated,
           updated_at_ms = excluded.updated_at_ms`,
      );
      for (const entry of entries) {
        const clean = entry.translated.trim();
        if (!entry.sourceHash || clean === "") continue;
        stmt.run(city, kind, lang, entry.sourceHash, clean, updatedAtMs);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  captionsManaged(city: string) {
    return this.closed || !!this.db.prepare("SELECT 1 FROM venue_managed_captions WHERE city=?").get(city);
  }

  manageCaptions(city: string) {
    this.db.prepare("INSERT OR IGNORE INTO venue_managed_captions(city) VALUES(?)").run(city);
  }

  transcriptsManaged(city: string) {
    return this.closed || !!this.db.prepare("SELECT 1 FROM venue_managed_transcripts WHERE city=?").get(city);
  }

  manageTranscripts(city: string) {
    this.db.prepare("INSERT OR IGNORE INTO venue_managed_transcripts(city) VALUES(?)").run(city);
  }

  boardActive(city: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM venue_board WHERE city=?").get(city);
  }

  registerBoard(city: string): void {
    this.db.prepare("INSERT OR IGNORE INTO venue_board(city) VALUES(?)").run(city);
  }

  getSlideConflict(eventRef: string): StoredSlideConflict | undefined {
    const row = this.db.prepare("SELECT * FROM venue_slide_conflicts WHERE event_ref = ?").get(eventRef) as
      | Record<string, unknown>
      | undefined;
    if (!row) return undefined;
    return {
      eventRef: String(row.event_ref ?? ""),
      takeRef: String(row.take_ref ?? ""),
      slideRefs: parseJsonArray<string>(row.slide_refs_json),
      updatedAtMs: Number(row.updated_at_ms ?? 0),
    };
  }

  upsertSlideConflict(eventRef: string, takeRef: string, slideRefs: readonly string[], updatedAtMs: number): void {
    this.db
      .prepare(
        `INSERT INTO venue_slide_conflicts (event_ref, take_ref, slide_refs_json, updated_at_ms)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(event_ref) DO UPDATE SET
           take_ref = excluded.take_ref,
           slide_refs_json = excluded.slide_refs_json,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(eventRef, takeRef, JSON.stringify(slideRefs), updatedAtMs);
  }

  clearSlideConflict(eventRef: string): void {
    this.db.prepare("DELETE FROM venue_slide_conflicts WHERE event_ref = ?").run(eventRef);
  }

  listSlideConflicts(): StoredSlideConflict[] {
    const rows = this.db.prepare("SELECT * FROM venue_slide_conflicts ORDER BY updated_at_ms DESC").all() as Record<string, unknown>[];
    return rows.map((row) => ({
      eventRef: String(row.event_ref ?? ""),
      takeRef: String(row.take_ref ?? ""),
      slideRefs: parseJsonArray<string>(row.slide_refs_json),
      updatedAtMs: Number(row.updated_at_ms ?? 0),
    }));
  }
}
