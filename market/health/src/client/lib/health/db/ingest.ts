/* 收到的结果文件入库（协议 2.3 第 4、5 步）。签名和解密在它前面（proto/result.ts、inbox.ts）。
     id 已入过库（含擦除留下的墓碑）→ seen，什么也不写；
     有不认得的指标或单位，或有哪一行会被拒收（例如数值指标的 v 是 "<5"）→ 整份先进待审（status = review），用户处理后才可见；
       不这样的话被拒的行只记个数、导入照样 done，重发回 seen，那几行就永远丢了（数据流分析 2026-11-16）；
     文件本身的 at、tz 不合格（不是毫秒整数、tz 超出 ±840）→ bad_result，丢弃并计数；
     否则整份是一个导入批次：import.uid = 结果文件的 id，来源 (lab|staff|room, 设备或房间 id)。
   staff: 的录入人（签名记录里的 e.by）放进 import.meta.by，首页据此写「录入人」。
   只返回代码，不放界面文字。
   已知缺口：room: 的观测协议要求记在 (home_assistant, s) 上，但 write() 一个批次只有一个来源，所以现在都记在 (room, 房间) 上，s 留在 detail。
   房间指标现在也都不在目录里（P22），所以 room: 的整份会先进待审。 */
import { allowedUnits } from "../metrics/units.ts";
import { uuidTimeStrict } from "./batches.ts";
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

/** 待审的候选（import.meta.candidates）的形状：界面逐行让用户指定指标和单位 */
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
  /* tz 不写按 0（协议没要求一定写）；写了就要是 ±840 内的整数 */
  const tz = doc.tz === undefined ? 0 : doc.tz;
  if (!Number.isSafeInteger(at) || (at as number) < 0 || !Array.isArray(doc.obs)) throw new HealthDbError("bad_result", "at or obs");
  if (!Number.isInteger(tz) || Math.abs(tz as number) > 840) throw new HealthDbError("bad_result", "tz");
  const idTime = uuidTimeStrict(id);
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
      /* 多单位的指标没写单位：不能默认成规范单位（血糖 5.5 没单位，按 mg/dL 存，要是原本是 mmol/L 就差 18 倍）；整份进待审，让用户选（需求 5.1） */
      if (units.length > 1 && (typeof l.u !== "string" || l.u === "")) return true;
      return typeof l.u === "string" && l.u !== "" && !units.includes(l.u);
    });
    /* 和 write() 同一套检查：这一行写进去会被拒收，就整份进待审 */
    const wouldReject = (l: ResultLine) => {
      const met = metricOf(l.code) as { code: string; unit: string; agg: string };
      return "reject" in checkRow({ id: 0, ...met } as Parameters<typeof checkRow>[0], rowOf(l));
    };
    const unknownOrBad = unknown || lines.some(wouldReject);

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
