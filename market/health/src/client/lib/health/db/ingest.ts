import { allowedUnits, sameInEveryUnit } from "../metrics/units.ts";
import { uuidTime } from "./batches.ts";
import type { Db } from "./engine.ts";
import { MAX_SKEW_MS } from "./merge.ts";
import { begin, checkRow, finish, HealthDbError, type ObsRow, PLAIN_UID, type RejectReason, write } from "./write.ts";

export interface ResultLine {
  code: string;
  v: number | string | null;
  u?: string | undefined;
  t?: number | undefined;
  end?: number | undefined;
  s?: string | undefined;
}

export interface IngestOutcome {
  outcome: "saved" | "seen" | "review";
  written: number;
  rejected: Partial<Record<RejectReason, number>>;
  importId?: number;
}

const SRC = /^(lab|staff|room):([a-z0-9-]{1,64})$/;
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);

export interface ResultCandidates {
  kind: "result";
  src: string;
  at: number;
  tz: number;
  lines: ResultLine[];
}

export function ingestResult(db: Db, doc: Record<string, unknown>, opts: { now?: number } = {}): IngestOutcome {
  const id = doc.id;
  const m = typeof doc.src === "string" ? SRC.exec(doc.src) : null;
  if (typeof id !== "string" || !PLAIN_UID.test(id) || !m) throw new HealthDbError("bad_result", "id or src");
  const at = doc.at;
  const tz = doc.tz === undefined ? 0 : doc.tz;
  if (!Number.isSafeInteger(at) || (at as number) < 0 || !Array.isArray(doc.obs)) throw new HealthDbError("bad_result", "at or obs");
  if (!Number.isInteger(tz) || Math.abs(tz as number) > 840) throw new HealthDbError("bad_result", "tz");
  const idTime = uuidTime(id);
  if (idTime !== null && idTime > (opts.now ?? Date.now()) + MAX_SKEW_MS) throw new HealthDbError("bad_result", "id from the future");
  const kind = m[1] as "lab" | "staff" | "room";
  const lines = doc.obs as ResultLine[];
  const rowOf = (l: ResultLine): ObsRow => ({
    metric: l.code,
    start_ms: typeof l.t === "number" ? l.t : (at as number),
    end_ms: typeof l.end === "number" ? l.end : null,
    tz_min: tz as number,
    value: l.v,
    unit: typeof l.u === "string" && l.u !== "" ? l.u : undefined,
    detail: l.s ? { s: l.s } : null,
  });

  return db.tx((): IngestOutcome => {
    if (db.all("SELECT 1 FROM import WHERE uid = ?", [id]).length) return { outcome: "seen", written: 0, rejected: {} };

    const known = new Map<string, { code: string; unit: string; agg: string } | null>();
    const metricOf = (code: string) => {
      if (!known.has(code))
        known.set(
          code,
          db.all<{ code: string; unit: string; agg: string }>("SELECT code, unit, agg FROM metric WHERE code = ?", [code])[0] ?? null,
        );
      return known.get(code) as { code: string; unit: string; agg: string } | null;
    };
    const unknown = lines.some((l) => {
      if (!isObj(l) || typeof l.code !== "string") return true;
      const met = metricOf(l.code);
      if (!met) return true;
      const numeric = met.agg !== "none" && met.agg !== "interval";
      if (!numeric) return false;
      const units = allowedUnits(met);
      if (units.length > 1 && (typeof l.u !== "string" || l.u === "") && !sameInEveryUnit(met)) return true;
      return typeof l.u === "string" && l.u !== "" && !units.includes(l.u);
    });
    const wouldReject = (l: ResultLine) => {
      const met = metricOf(l.code) as { code: string; unit: string; agg: string };
      return "reject" in checkRow({ id: 0, ...met } as Parameters<typeof checkRow>[0], rowOf(l));
    };
    const taken = new Set<string>();
    const twoAtOnce = lines.some((l) => {
      const point = JSON.stringify([l.code, l.t ?? at]);
      return taken.size === taken.add(point).size;
    });
    const unknownOrBad = unknown || twoAtOnce || lines.some(wouldReject);

    const source = { connector: kind, externalId: m[2] as string, name: m[2] as string };
    const meta: Record<string, unknown> = { src: doc.src, at };
    const rec = isObj(doc.sig) && isObj(doc.sig.rec) ? doc.sig.rec : null;
    if (kind === "staff" && typeof rec?.e?.by === "string") meta.by = rec.e.by;

    if (unknownOrBad) {
      const cand: ResultCandidates = {
        kind: "result",
        src: doc.src as string,
        at: at as number,
        tz: tz as number,
        lines: lines.map(({ code, v, u, t, end, s }) => ({ code, v, u, t, end, s })),
      };
      const { importId } = begin(db, source, "result@1", null, { uid: id, review: { candidates: cand } });
      const keep = (db.all<{ meta: string }>("SELECT meta FROM import WHERE id = ?", [importId])[0] as { meta: string }).meta;
      db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ ...meta, ...JSON.parse(keep) }), importId]);
      return { outcome: "review", written: 0, rejected: {}, importId };
    }

    const { importId } = begin(db, source, "result@1", null, { uid: id });
    db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(meta), importId]);
    const rows: ObsRow[] = lines.map(rowOf);
    const res = write(db, importId, rows);
    finish(db, importId, opts);
    return { outcome: "saved", written: res.written, rejected: res.rejected, importId };
  });
}
