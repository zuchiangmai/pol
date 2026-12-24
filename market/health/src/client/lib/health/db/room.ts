import { BED_CODES, BED_VITALS, holdOf, isNightly, SIDE_PRIORITY } from "../metrics/bed.ts";
import { localDay } from "../score/sleep/clock.ts";
import type { Db } from "./engine.ts";
import { erase } from "./erase.ts";
import { rebuildSleepRange } from "./sleep-night.ts";
import { begin, finish, HealthDbError, type ObsRow, parseMeta, type RejectReason, sourceId, type WriteResult, write } from "./write.ts";

type Side = "left" | "right";

export interface RoomRow extends ObsRow {
  side?: Side | undefined;
}

export interface RoomImport {
  room: string;
  name: string;
  stay: string;
  rows: readonly RoomRow[];
  end?: { ms: number; tz_min: number } | undefined;
  upTo?: number | undefined;
}

const ROOM_PRIORITY = 50;
const PARSER = "room-v1";
const ROOM = /^[a-z0-9-]{1,64}$/;
const STAY = /^[A-Za-z0-9_-]{22}$/;
const okTime = (r: { start_ms: number; tz_min: number }): boolean =>
  Number.isSafeInteger(r.start_ms) && r.start_ms >= 0 && Number.isSafeInteger(r.tz_min) && Math.abs(r.tz_min) <= 840;

const sourceOf = (room: string, metric: string, side: Side | null): string =>
  BED_VITALS.has(metric) ? `${room}/bed${side ? `-${side}` : ""}` : side ? `${room}/${side}` : room;
const sourcesOf = (room: string): string[] => [
  room,
  `${room}/left`,
  `${room}/right`,
  `${room}/bed`,
  `${room}/bed-left`,
  `${room}/bed-right`,
];
const sideOf = (externalId: string): Side | null => {
  const end = externalId.split("/")[1]?.replace(/^bed-/, "");
  return end === "left" || end === "right" ? end : null;
};

const roomPriority = (externalId: string): number => (externalId.includes("/") ? SIDE_PRIORITY : ROOM_PRIORITY);

function changes(db: Db, sid: number, rows: readonly ObsRow[]): boolean {
  const ids = new Map<string, number | null>();
  const stmt = db.prepare("SELECT value, detail FROM observation WHERE metric_id = ? AND start_ms = ? AND source_id = ?");
  try {
    for (const r of rows) {
      if (!ids.has(r.metric)) ids.set(r.metric, db.all<{ id: number }>("SELECT id FROM metric WHERE code = ?", [r.metric])[0]?.id ?? null);
      const id = ids.get(r.metric);
      if (id === null || id === undefined) continue;
      const old = stmt.all<{ value: number | string | null; detail: string | null }>([id, r.start_ms, sid])[0];
      if (!old) continue;
      if (old.value === null ? r.value !== null : r.value === null || Number(old.value) !== Number(r.value)) return true;
      if ((old.detail ?? null) !== (r.detail ? JSON.stringify(r.detail) : null)) return true;
    }
  } finally {
    stmt.finalize();
  }
  return false;
}

function openImport(
  db: Db,
  source: { connector: string; externalId: string; name: string; priority: number },
  stay: string,
  day: string,
  rows: readonly ObsRow[],
) {
  const sid = sourceId(db, source);
  const found = changes(db, sid, rows)
    ? undefined
    : db.all<{ id: number; status: string }>(
        `SELECT id, status FROM import
      WHERE source_id = ? AND parser = '${PARSER}' AND status IN ('running', 'done')
        AND json_valid(meta) AND json_extract(meta, '$.stay') = ? AND json_extract(meta, '$.day') = ?
      ORDER BY uid DESC LIMIT 1`,
        [sid, stay, day],
      )[0];
  if (found) {
    if (found.status === "done") db.exec("UPDATE import SET status = 'running' WHERE id = ?", [found.id]);
    return { importId: Number(found.id), fresh: false };
  }
  const { importId } = begin(db, source, PARSER);
  const meta = parseMeta(db.all<{ meta: string | null }>("SELECT meta FROM import WHERE id = ?", [importId])[0]?.meta);
  db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ ...meta, stay, day }), importId]);
  return { importId, fresh: true };
}

function ends(db: Db, stay: string, end: { ms: number; tz_min: number }): [string, ObsRow][] {
  const ids: number[] = [];
  const spans = new Map<string, { source: number; metric: number; lo: number; hi: number }>();
  for (const i of db.all<{ id: number; source_id: number; meta: string | null }>(
    `SELECT id, source_id, meta FROM import
      WHERE parser = '${PARSER}' AND status IN ('running', 'done') AND json_valid(meta) AND json_extract(meta, '$.stay') = ?`,
    [stay],
  )) {
    ids.push(Number(i.id));
    for (const [metric, [lo, hi]] of Object.entries(parseMeta(i.meta).span ?? {})) {
      const key = `${i.source_id} ${metric}`;
      const cur = spans.get(key);
      spans.set(key, {
        source: Number(i.source_id),
        metric: Number(metric),
        lo: Math.min(cur?.lo ?? lo, lo),
        hi: Math.max(cur?.hi ?? hi, hi),
      });
    }
  }
  if (!ids.length) return [];
  const mine = `import_id IN (${ids.map(() => "?").join(", ")})`;
  const out: [string, ObsRow][] = [];
  for (const sp of spans.values()) {
    const m = db.all<{ code: string; agg: string }>("SELECT code, agg FROM metric WHERE id = ?", [sp.metric])[0];
    const ext = db.all<{ external_id: string }>("SELECT external_id FROM source WHERE id = ?", [sp.source])[0]?.external_id;
    if (m?.agg !== "level" || ext === undefined) continue;
    const at = (start_ms: number, tz_min: number): [string, ObsRow] => [
      ext,
      { metric: m.code, start_ms, end_ms: null, tz_min, value: null },
    ];
    if (sp.lo < end.ms) out.push(at(end.ms, end.tz_min));
    if (sp.hi < end.ms) continue;
    for (const r of db.all<{ start_ms: number; tz_min: number }>(
      `SELECT start_ms, tz_min FROM observation
        WHERE metric_id = ? AND start_ms > ? AND start_ms <= ? AND source_id = ? AND value IS NOT NULL AND ${mine}`,
      [sp.metric, end.ms, sp.hi, sp.source, ...ids],
    ))
      out.push(at(Number(r.start_ms), Number(r.tz_min)));
  }
  return out;
}

export interface RoomReading {
  side: Side | null;
  code: string;
  value: number | null;
  at: number;
}

export function roomFirst(db: Db, room: string): Side[] {
  if (!ROOM.test(room)) throw new HealthDbError("bad_args", "room");
  return db
    .all<{ external_id: string }>("SELECT external_id FROM source WHERE connector = 'room' AND external_id IN (?, ?) AND priority < ?", [
      `${room}/left`,
      `${room}/right`,
      SIDE_PRIORITY,
    ])
    .map((r) => (r.external_id.endsWith("/left") ? "left" : "right"));
}

export function setRoomFirst(db: Db, a: { room: string; side: Side; first: boolean; set_at: string; set_by: string }): void {
  if (!ROOM.test(a.room)) throw new HealthDbError("bad_args", "room");
  if (a.side !== "left" && a.side !== "right") throw new HealthDbError("bad_args", "side");
  if (!/^(0|[1-9][0-9]{0,18})$/.test(a.set_at) || typeof a.set_by !== "string" || a.set_by.length > 200)
    throw new HealthDbError("bad_args", "stamp");
  db.tx(() => {
    const s = db.all<{ id: number; meta: string | null }>("SELECT id, meta FROM source WHERE connector = 'room' AND external_id = ?", [
      `${a.room}/${a.side}`,
    ])[0];
    if (!s) throw new HealthDbError("bad_args", "source");
    const meta = { ...parseMeta(s.meta), set_at: a.set_at, set_by: a.set_by };
    db.exec("UPDATE source SET priority = ?, meta = ? WHERE id = ?", [a.first ? ROOM_PRIORITY : SIDE_PRIORITY, JSON.stringify(meta), s.id]);
  });
}

export function roomLatest(db: Db, room: string, before = Number.MAX_SAFE_INTEGER): RoomReading[] {
  if (!Number.isSafeInteger(before)) throw new HealthDbError("bad_args", "before");
  if (!ROOM.test(room)) throw new HealthDbError("bad_args", "room");
  const sources = db.all<{ id: number; external_id: string }>(
    "SELECT id, external_id FROM source WHERE connector = 'room' AND external_id IN (?, ?, ?, ?, ?, ?)",
    sourcesOf(room),
  );
  if (!sources.length) return [];
  const bed = [...BED_CODES];
  const metrics = db.all<{ id: number; code: string }>(
    `SELECT id, code FROM metric WHERE agg = 'level' OR code IN (${bed.map(() => "?").join(", ")})`,
    bed,
  );
  const out: RoomReading[] = [];
  const stmt = db.prepare(
    "SELECT start_ms, value FROM v_observation WHERE metric_id = ? AND source_id = ? AND start_ms <= ? AND (value IS NULL OR typeof(value) IN ('integer', 'real')) ORDER BY start_ms DESC LIMIT 1",
  );
  try {
    for (const s of sources) {
      const side = sideOf(s.external_id);
      for (const m of metrics) {
        const r = stmt.all<{ start_ms: number; value: number | null }>([m.id, s.id, before])[0];
        if (r) out.push({ side, code: m.code, value: r.value === null ? null : Number(r.value), at: Number(r.start_ms) });
      }
    }
  } finally {
    stmt.finalize();
  }
  return out;
}

export interface RoomBucket {
  at: number;
  avg: number;
  min: number;
  max: number;
  ms: number;
  imp: string;
}

export interface RoomSeries {
  room: string;
  name: string;
  side: Side | null;
  code: string;
  unit: string;
  tz_min: number;
  buckets: RoomBucket[];
  gaps?: [from: number, to: number][];
}

const MAX_BUCKETS = 2000;

const READING_MS = 60_000;
const SHOWN_MS = 10 * READING_MS;

export interface RoomPastStay {
  stay: string;
  room: string;
  name: string;
  from: number;
  to: number;
  tz_min: number;
  bed: boolean;
}

export function roomStays(db: Db): RoomPastStay[] {
  const rows = db.all<{ stay: string; ext: string; name: string; source_id: number; metric_id: number; lo: number; hi: number }>(
    `SELECT json_extract(i.meta, '$.stay') AS stay, s.external_id AS ext, s.name AS name, s.id AS source_id,
        CAST(e.key AS INTEGER) AS metric_id, json_extract(e.value, '$[0]') AS lo, json_extract(e.value, '$[1]') AS hi
       FROM import i JOIN source s ON s.id = i.source_id, json_each(i.meta, '$.span') e
      WHERE s.connector = 'room' AND i.parser = '${PARSER}' AND i.status IN ('running', 'done') AND json_valid(i.meta)
        AND json_type(i.meta, '$.stay') = 'text'`,
  );
  const codes = [...BED_CODES];
  const bed = new Set(
    db.all<{ id: number }>(`SELECT id FROM metric WHERE code IN (${codes.map(() => "?").join(", ")})`, codes).map((r) => Number(r.id)),
  );
  const tz = db.prepare("SELECT tz_min FROM observation WHERE metric_id = ? AND start_ms = ? AND source_id = ?");
  const by = new Map<string, RoomPastStay & { last: [number, number, number] }>();
  try {
    for (const r of rows) {
      const lo = Number(r.lo);
      const hi = Number(r.hi);
      if (!STAY.test(r.stay) || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)) continue;
      const [room = "", side] = r.ext.split("/");
      if (!ROOM.test(room)) continue;
      const cur = by.get(r.stay);
      if (!cur) {
        by.set(r.stay, {
          stay: r.stay,
          room,
          name: r.name,
          from: lo,
          to: hi,
          tz_min: 0,
          bed: bed.has(Number(r.metric_id)),
          last: [r.metric_id, hi, r.source_id],
        });
        continue;
      }
      if (!side) cur.name = r.name;
      if (bed.has(Number(r.metric_id))) cur.bed = true;
      cur.from = Math.min(cur.from, lo);
      if (hi > cur.to) {
        cur.to = hi;
        cur.last = [r.metric_id, hi, r.source_id];
      }
    }
    const out: RoomPastStay[] = [];
    for (const { last, ...s } of by.values()) {
      if (s.to + READING_MS - s.from < SHOWN_MS) continue;
      const t = tz.all<{ tz_min: number }>(last)[0]?.tz_min;
      out.push({ ...s, tz_min: t === undefined ? 0 : Number(t) });
    }
    return out.sort((a, b) => b.from - a.from);
  } finally {
    tz.finalize();
  }
}

export function roomSeries(
  db: Db,
  a: {
    room?: string | undefined;
    from: number;
    to: number;
    size: number;
    shift?: number | undefined;
    until?: number | undefined;
    heard?: Readonly<Record<string, number>> | undefined;
    codes?: readonly string[] | undefined;
  },
): RoomSeries[] {
  if (a.room !== undefined && !ROOM.test(a.room)) throw new HealthDbError("bad_args", "room");
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);
  if (!ok(a.from) || !ok(a.to) || !ok(a.size) || a.size < 60_000 || a.to <= a.from) throw new HealthDbError("bad_args", "range");
  if ((a.to - a.from) / a.size > MAX_BUCKETS) throw new HealthDbError("bad_args", "size");
  if (a.until !== undefined && !ok(a.until)) throw new HealthDbError("bad_args", "range");
  const shift = ok(a.shift) ? ((a.shift % a.size) + a.size) % a.size : 0;
  const sources = db.all<{ id: number; external_id: string; name: string }>(
    a.room === undefined
      ? "SELECT id, external_id, name FROM source WHERE connector = 'room'"
      : "SELECT id, external_id, name FROM source WHERE connector = 'room' AND external_id IN (?, ?, ?, ?, ?, ?)",
    a.room === undefined ? [] : sourcesOf(a.room),
  );
  if (!sources.length) return [];
  const metrics = db.all<{ id: number; code: string; unit: string; source_id: number }>(
    `SELECT DISTINCT m.id, m.code, m.unit, d.source_id FROM daily d JOIN metric m ON m.id = d.metric_id
      WHERE (m.agg = 'level' OR m.code IN (${[...BED_CODES].map(() => "?").join(", ")}))
        AND d.source_id IN (${sources.map(() => "?").join(", ")})`,
    [...BED_CODES, ...sources.map((s) => s.id)],
  );
  const out: RoomSeries[] = [];
  const before = db.prepare(
    `SELECT start_ms, tz_min, value, value IS NULL AND detail IS NOT NULL AS cut, (SELECT uid FROM import WHERE id = import_id) AS imp
       FROM v_observation WHERE metric_id = ? AND source_id = ? AND start_ms < ? ORDER BY start_ms DESC LIMIT 1`,
  );
  const inside = db.prepare(
    `SELECT start_ms, tz_min, value, value IS NULL AND detail IS NOT NULL AS cut, (SELECT uid FROM import WHERE id = import_id) AS imp
       FROM v_observation WHERE metric_id = ? AND source_id = ? AND start_ms >= ? AND start_ms < ? ORDER BY start_ms`,
  );
  type Row = { start_ms: number; tz_min: number; value: number | string | null; cut: number; imp?: string | null };
  const num = (v: Row["value"]): number | null => (v === null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  try {
    for (const s of sources) {
      const [room] = s.external_id.split("/");
      const side = sideOf(s.external_id);
      for (const m of metrics) {
        if (m.source_id !== s.id || (a.codes && !a.codes.includes(m.code))) continue;
        const first = inside.all<Row>([m.id, s.id, a.from, a.to]);
        const prior = first.length ? undefined : before.all<Row>([m.id, s.id, a.from])[0];
        const anchor = first.at(-1) ?? prior;
        if (!anchor) continue;
        const tz = Number(anchor.tz_min);
        const bucketOf = (t: number): number => Math.floor((t + tz * 60_000 - shift) / a.size) * a.size - tz * 60_000 + shift;
        const lo = a.until === undefined ? a.from : bucketOf(a.from);
        const hi = a.until === undefined ? a.to : Math.max(Math.min(bucketOf(a.to - 1) + a.size, a.until), a.to);
        const rows = lo === a.from && hi === a.to ? first : inside.all<Row>([m.id, s.id, lo, hi]);
        const seed = before.all<Row>([m.id, s.id, lo])[0];
        const list: Row[] = seed ? [seed, ...rows] : rows;
        const acc = new Map<number, { sum: number; ms: number; min: number; max: number; imp: string }>();
        const gaps: [number, number][] = [];
        const known = Math.min(hi, a.heard?.[room ?? ""] ?? hi);
        for (const [i, r] of list.entries()) {
          const v = num(r.value);
          if (Number(r.cut)) {
            const gap: [number, number] = [Math.max(Number(r.start_ms), lo), Math.min(Number(list[i + 1]?.start_ms ?? known), hi)];
            if (gap[1] > gap[0]) gaps.push(gap);
          }
          if (isNightly(m.code) && Number(r.start_ms) < lo) continue;
          if (v === null) continue;
          let t = Math.max(Number(r.start_ms), lo);
          const end = Math.min(Number(list[i + 1]?.start_ms ?? known), hi, Number(r.start_ms) + holdOf(m.code));
          while (t < end) {
            const b = bucketOf(t);
            const stop = Math.min(end, b + a.size);
            const cur = acc.get(b) ?? { sum: 0, ms: 0, min: v, max: v, imp: "" };
            if (r.imp) cur.imp = r.imp;
            if (isNightly(m.code)) {
              acc.set(b, { sum: v, ms: 1, min: v, max: v, imp: cur.imp });
              break;
            }
            cur.sum += v * (stop - t);
            cur.ms += stop - t;
            cur.min = Math.min(cur.min, v);
            cur.max = Math.max(cur.max, v);
            acc.set(b, cur);
            t = stop;
          }
        }
        const buckets = [...acc.entries()]
          .filter(([, c]) => c.ms > 0)
          .sort(([x], [y]) => x - y)
          .map(([at, c]) => ({ at, avg: c.sum / c.ms, min: c.min, max: c.max, ms: c.ms, imp: c.imp }));
        if (buckets.length)
          out.push({
            room: room ?? s.external_id,
            name: s.name,
            side,
            code: m.code,
            unit: m.unit,
            tz_min: tz,
            buckets,
            ...(gaps.length ? { gaps } : {}),
          });
      }
    }
  } finally {
    before.finalize();
    inside.finalize();
  }
  return out;
}

export const BED_REACH_MS = 3 * 3_600_000;

export function importRoom(db: Db, a: RoomImport, now: number): WriteResult {
  if (!ROOM.test(a.room)) throw new HealthDbError("bad_args", "room");
  if (!STAY.test(a.stay)) throw new HealthDbError("bad_args", "stay");
  if (a.end && !okTime({ start_ms: a.end.ms, tz_min: a.end.tz_min })) throw new HealthDbError("bad_args", "end");
  if (a.upTo !== undefined && !(Number.isSafeInteger(a.upTo) && a.upTo >= 0)) throw new HealthDbError("bad_args", "upTo");
  const done = a.end ? Math.min(now, a.end.ms) : Math.min(now, a.upTo ?? now);
  const out: WriteResult = { written: 0, rejected: {} };
  const reject = (why: RejectReason, n = 1) => {
    out.rejected[why] = (out.rejected[why] ?? 0) + n;
  };
  const flush = (rows: Iterable<[string, ObsRow]>, count: boolean) => {
    const groups = new Map<string, { externalId: string; day: string; rows: ObsRow[] }>();
    for (const [externalId, row] of rows) {
      const day = localDay(row.start_ms, row.tz_min);
      const key = `${externalId} ${day}`;
      const g = groups.get(key) ?? { externalId, day, rows: [] };
      g.rows.push(row);
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      const source = { connector: "room", externalId: g.externalId, name: a.name, priority: roomPriority(g.externalId) };
      const { importId, fresh } = openImport(db, source, a.stay, g.day, g.rows);
      const r = write(db, importId, g.rows);
      if (fresh && r.written === 0) db.exec("DELETE FROM import WHERE id = ?", [importId]);
      else finish(db, importId, { now: done });
      if (!count) continue;
      out.written += r.written;
      for (const why of Object.keys(r.rejected) as RejectReason[]) reject(why, r.rejected[why] ?? 0);
    }
  };
  const data: [string, ObsRow][] = [];
  for (const { side, ...row } of a.rows) {
    if (!okTime(row) || (a.end && row.start_ms >= a.end.ms)) {
      reject("time");
      continue;
    }
    data.push([sourceOf(a.room, row.metric, side === "left" || side === "right" ? side : null), row]);
  }
  return db.tx(() => {
    flush(data, true);
    if (a.end) flush(ends(db, a.stay, a.end), false);
    if (!data.length) return out;
    let from = Number.POSITIVE_INFINITY;
    let to = Number.NEGATIVE_INFINITY;
    for (const [, r] of data) {
      from = Math.min(from, r.start_ms - BED_REACH_MS);
      to = Math.max(to, r.start_ms);
    }
    const room = sourcesOf(a.room);
    const bed = db.all(
      `SELECT 1 FROM observation WHERE metric_id = (SELECT id FROM metric WHERE code = 'x:bed_occupied')
        AND source_id IN (SELECT id FROM source WHERE connector = 'room' AND external_id IN (${room.map(() => "?").join(", ")}))
        AND start_ms BETWEEN ? AND ? LIMIT 1`,
      [...room, from, to],
    ).length;
    if (bed) rebuildSleepRange(db, from, to);
    return out;
  });
}

export function eraseRoomStay(db: Db, stay: string): { erased: number } {
  if (!STAY.test(stay)) throw new HealthDbError("bad_args", "stay");
  return db.tx(() => {
    const ids = db.all<{ id: number; meta: string | null }>(
      `SELECT id, meta FROM import WHERE parser = '${PARSER}' AND status IN ('running', 'done') AND json_valid(meta) AND json_extract(meta, '$.stay') = ?`,
      [stay],
    );
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const { id, meta } of ids) {
      for (const [a, b] of Object.values(parseMeta(meta).span ?? {})) {
        lo = Math.min(lo, a);
        hi = Math.max(hi, b);
      }
      erase(db, Number(id));
    }
    if (lo <= hi) rebuildSleepRange(db, lo, hi);
    return { erased: ids.length };
  });
}
