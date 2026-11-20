/* 睡眠的导入：认出是哪一种导出、读出睡眠的样本、算成每一夜。在 worker 里跑（../import.worker.ts），测试直接调。
   全在本机：文件从头到尾不发给任何人。

   - 苹果健康：「导出所有健康数据」给的 export.zip（里面最大的那个 .xml，中文系统上叫「导出.xml」），或者解开的 xml。
     几百 MB 到几 GB，边解压边找睡眠分析那几行（HKCategoryTypeIdentifierSleepAnalysis），别的一概跳过。
   - Health Connect：「导出」给的 zip，里面是一个 SQLite 库；也认直接给库文件。睡眠在 sleep_session 开头的表里，
     阶段在 sleep_stage 开头的表里（parent_key 指着那一段）。三星健康、小米这些写进 Health Connect 的都在里面。

   认不出、读坏了、里面没有睡眠，抛一个 ReadError，code 是 unknown、broken、nosleep 之一，界面照它说话。 */

import type { SleepKind, SleepNight } from "../../model.ts";
import { nightsOf, type Sample, type SampleKind } from "./nights.ts";
import { open, type SqlFile, type SqlTable, type SqlValue } from "./sqlite.ts";
import { bytes, entries, stream } from "./zip.ts";

/** Why a file could not be read: not an export known here, an export that is damaged, one with no sleep in it. */
export type ReadCode = "unknown" | "broken" | "nosleep";

export interface ReadError extends Error {
  readonly code: ReadCode;
}

const fail = (code: ReadCode): ReadError => Object.assign(new Error(code), { code });

/** The code of a ReadError; undefined for any other error. */
export const codeOf = (e: unknown): ReadCode | undefined => {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "unknown" || code === "broken" || code === "nosleep" ? code : undefined;
};

/* 苹果健康里睡眠分析的值 → 样本的种类；很早的导出写的是数字 */
const APPLE: Readonly<Record<string, SampleKind>> = {
  InBed: "bed",
  Asleep: "asleep",
  AsleepUnspecified: "asleep",
  Awake: "awake",
  AsleepCore: "light",
  AsleepDeep: "deep",
  AsleepREM: "rem",
};
const APPLE_NUM: readonly SampleKind[] = ["bed", "asleep", "awake", "light", "deep", "rem"];
const KEY = 'type="HKCategoryTypeIdentifierSleepAnalysis"';
const DATE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2}) ?([+-])(\d{2}):?(\d{2})$/;
const ENT: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s: string): string =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) =>
    e[0] === "#"
      ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : (ENT[e] ?? m),
  );

/* "2026-09-27 07:12:03 +0800" → [毫秒, 时区的分钟] */
export function appleDate(s: string | undefined): [number, number] | null {
  const m = DATE.exec(s ?? "");
  if (!m) return null;
  const n = (i: number): number => Number(m[i]);
  const off = (m[7] === "-" ? -1 : 1) * (n(8) * 60 + n(9));
  return [Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5), n(6)) - off * 60000, off];
}

function appleSample(tag: string): Sample | null {
  const a: Record<string, string> = {};
  for (const m of tag.matchAll(/(\w+)="([^"]*)"/g)) a[m[1] as string] = m[2] as string;
  const s = appleDate(a.startDate);
  const e = appleDate(a.endDate);
  const v = String(a.value ?? "").replace("HKCategoryValueSleepAnalysis", "");
  const k = APPLE[v] ?? APPLE_NUM[Number(v)];
  if (!s || !e || !k) return null;
  return { s: s[0], e: e[0], k, src: unxml(a.sourceName ?? ""), off: e[1] };
}

/* 边读边找：只看睡眠分析的 <Record …>，一行一行的心率、步数都跳过去 */
export async function appleSamples(
  readable: ReadableStream<Uint8Array>,
  total = 0,
  progress: (p: number) => void = () => {},
): Promise<Sample[]> {
  let seen = 0;
  const counted = readable.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        seen += chunk.length;
        c.enqueue(chunk);
      },
    }),
  );
  // The DOM types give a decoder's writable side BufferSource, which a stream of bytes is.
  const reader = counted.pipeThrough(new TextDecoderStream() as TransformStream<Uint8Array, string>).getReader();
  const out: Sample[] = [];
  let buf = "";
  let looked = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += value;
    if (!looked && buf.length > 64) {
      looked = true;
      if (!/<(\?xml|HealthData|!DOCTYPE)/.test(buf.slice(0, 4096))) throw fail("unknown");
    }
    let p = 0;
    for (;;) {
      const i = buf.indexOf(KEY, p);
      if (i < 0) {
        p = Math.max(p, buf.length - KEY.length);
        break;
      }
      const from = buf.lastIndexOf("<", i);
      const to = buf.indexOf(">", i);
      if (to < 0) {
        p = from;
        break;
      }
      const x = appleSample(buf.slice(from, to));
      if (x) out.push(x);
      p = to + 1;
    }
    buf = buf.slice(p);
    if (total) progress(Math.min(1, seen / total));
    if (done) break;
  }
  return out;
}

/* Health Connect 的阶段 → 样本的种类（SleepSessionRecord 的 STAGE_TYPE_*） */
const HC: readonly SampleKind[] = ["bed", "awake", "asleep", "out", "light", "deep", "rem", "awake"];
const ms = (v: SqlValue | undefined): number => (typeof v === "number" ? (Math.abs(v) < 1e11 ? v * 1000 : v) : Number.NaN);
const mins = (v: SqlValue | undefined): number => (typeof v === "number" ? Math.round(v / 60) : 0);

export function hcSamples(db: SqlFile): Sample[] {
  const tables = db.tables();
  const pick = (re: RegExp): SqlTable | undefined => tables.find((t) => re.test(t.name));
  const sess = pick(/^sleep_session/);
  const stages = pick(/^sleep_stage/);
  const apps = pick(/^application_info/);
  if (!sess) return [];
  const col = (t: SqlTable, ...names: string[]): string | undefined => names.find((n) => t.columns.includes(n));
  const name = new Map<SqlValue | undefined, SqlValue | undefined>();
  if (apps) {
    const idc = col(apps, "row_id", "id");
    const nc = col(apps, "app_name", "package_name");
    if (idc && nc) for (const r of db.rows(apps.name)) name.set(r[idc], r[nc]);
  }
  const S = {
    id: col(sess, "row_id", "id"),
    s: col(sess, "start_time"),
    e: col(sess, "end_time"),
    off: col(sess, "end_zone_offset", "start_zone_offset"),
    app: col(sess, "app_info_id"),
  };
  if (!S.id || !S.s || !S.e) throw fail("broken");
  const byParent = new Map<
    SqlValue | undefined,
    { readonly s: SqlValue | undefined; readonly e: SqlValue | undefined; readonly k: SqlValue | undefined }[]
  >();
  if (stages) {
    const T = {
      p: col(stages, "parent_key"),
      s: col(stages, "stage_start_time", "start_time"),
      e: col(stages, "stage_end_time", "end_time"),
      k: col(stages, "stage_type"),
    };
    if (T.p && T.s && T.e && T.k) {
      for (const r of db.rows(stages.name)) {
        const list = byParent.get(r[T.p]) ?? [];
        list.push({ s: r[T.s], e: r[T.e], k: r[T.k] });
        byParent.set(r[T.p], list);
      }
    }
  }
  const out: Sample[] = [];
  for (const r of db.rows(sess.name)) {
    const app = S.app === undefined ? undefined : r[S.app];
    const src = String(name.get(app) ?? app ?? "");
    const off = mins(S.off === undefined ? undefined : r[S.off]);
    const kids = byParent.get(r[S.id]) ?? [];
    if (!kids.length) {
      out.push({ s: ms(r[S.s]), e: ms(r[S.e]), k: "asleep", src, off });
      continue;
    }
    for (const k of kids) {
      const kind = (typeof k.k === "number" ? HC[k.k] : undefined) ?? "asleep";
      out.push({ s: ms(k.s), e: ms(k.e), k: kind, src, off });
    }
  }
  return out.filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e));
}

const head = async (blob: Blob, n: number): Promise<Uint8Array> => new Uint8Array(await blob.slice(0, n).arrayBuffer());
const starts = (b: Uint8Array, s: string): boolean => [...s].every((c, i) => b[i] === c.charCodeAt(0));

/** What an export holds: which kind it was, the nights in it, how many samples they were made of. */
export interface Read {
  readonly kind: SleepKind;
  readonly nights: SleepNight[];
  readonly samples: number;
}

/* 一个文件 → 它是哪一种、里面的每一夜。progress(0..1) */
export async function readSleep(file: Blob, progress: (p: number) => void = () => {}): Promise<Read> {
  const top = await head(file, 16);
  let kind: SleepKind;
  let samples: Sample[];
  try {
    if (starts(top, "PK\x03\x04") || starts(top, "PK\x05\x06")) {
      const list = await entries(file);
      const db = list.find((x) => /\.(db|sqlite3?)$/i.test(x.name));
      if (db) {
        kind = "hc";
        samples = hcSamples(open(await bytes(file, db, (n) => progress(n / (db.size || 1)))));
      } else {
        const xml = list.filter((x) => /\.xml$/i.test(x.name) && !/cda/i.test(x.name)).sort((a, b) => b.size - a.size)[0];
        if (!xml) throw fail("unknown");
        kind = "apple";
        samples = await appleSamples(await stream(file, xml), xml.size, progress);
      }
    } else if (starts(top, "SQLite format 3")) {
      kind = "hc";
      samples = hcSamples(open(new Uint8Array(await file.arrayBuffer())));
    } else {
      kind = "apple";
      samples = await appleSamples(file.stream() as ReadableStream<Uint8Array>, file.size, progress);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw codeOf(e) ? e : fail(/zip|sqlite|method/i.test(message) ? "broken" : "unknown");
  }
  const nights = [...nightsOf(samples).values()];
  if (!nights.length) throw fail("nosleep");
  progress(1);
  return { kind, nights, samples: samples.length };
}
