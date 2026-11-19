/* 睡眠的导入：认出是哪一种导出、读出睡眠的样本、算成每一夜。在 worker 里跑（apps/sleep/import.worker.js），测试直接调。
   全在本机：文件从头到尾不发给任何人。

   - 苹果健康：「导出所有健康数据」给的 export.zip（里面最大的那个 .xml，中文系统上叫「导出.xml」），或者解开的 xml。
     几百 MB 到几 GB，边解压边找睡眠分析那几行（HKCategoryTypeIdentifierSleepAnalysis），别的一概跳过。
   - Health Connect：「导出」给的 zip，里面是一个 SQLite 库；也认直接给库文件。睡眠在 sleep_session 开头的表里，
     阶段在 sleep_stage 开头的表里（parent_key 指着那一段）。三星健康、小米这些写进 Health Connect 的都在里面。

   认不出、读坏了、里面没有睡眠，抛一个 Error，message 是 unknown、broken、nosleep 之一，界面照它说话。 */
import { entries, stream, bytes } from "./zip.js";
import { open } from "./sqlite.js";
import { nightsOf } from "./sleep.js";

const fail = (code) => Object.assign(new Error(code), { code });

/* 苹果健康里睡眠分析的值 → 样本的种类；很早的导出写的是数字 */
const APPLE = { InBed: "bed", Asleep: "asleep", AsleepUnspecified: "asleep", Awake: "awake", AsleepCore: "light", AsleepDeep: "deep", AsleepREM: "rem" };
const APPLE_NUM = ["bed", "asleep", "awake", "light", "deep", "rem"];
const KEY = 'type="HKCategoryTypeIdentifierSleepAnalysis"';
const DATE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2}) ?([+-])(\d{2}):?(\d{2})$/;
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m));

/* "2026-09-27 07:12:03 +0800" → [毫秒, 时区的分钟] */
export function appleDate(s) {
  const m = DATE.exec(s || "");
  if (!m) return null;
  const off = (m[7] === "-" ? -1 : 1) * (+m[8] * 60 + +m[9]);
  return [Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - off * 60000, off];
}

function appleSample(tag) {
  const a = {};
  for (const m of tag.matchAll(/(\w+)="([^"]*)"/g)) a[m[1]] = m[2];
  const s = appleDate(a.startDate), e = appleDate(a.endDate);
  const v = String(a.value || "").replace("HKCategoryValueSleepAnalysis", "");
  const k = APPLE[v] ?? APPLE_NUM[+v];
  if (!s || !e || !k) return null;
  return { s: s[0], e: e[0], k, src: unxml(a.sourceName || ""), off: e[1] };
}

/* 边读边找：只看睡眠分析的 <Record …>，一行一行的心率、步数都跳过去 */
export async function appleSamples(readable, total = 0, progress = () => {}) {
  let seen = 0;
  const counted = readable.pipeThrough(new TransformStream({ transform(chunk, c) { seen += chunk.length; c.enqueue(chunk); } }));
  const reader = counted.pipeThrough(new TextDecoderStream()).getReader();
  const out = [];
  let buf = "", looked = false;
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
      if (i < 0) { p = Math.max(p, buf.length - KEY.length); break; }
      const from = buf.lastIndexOf("<", i), to = buf.indexOf(">", i);
      if (to < 0) { p = from; break; }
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
const HC = ["bed", "awake", "asleep", "out", "light", "deep", "rem", "awake"];
const ms = (v) => (typeof v === "number" ? (Math.abs(v) < 1e11 ? v * 1000 : v) : NaN);
const mins = (v) => (typeof v === "number" ? Math.round(v / 60) : 0);

export function hcSamples(db) {
  const tables = db.tables();
  const pick = (re) => tables.find((t) => re.test(t.name));
  const sess = pick(/^sleep_session/), stages = pick(/^sleep_stage/), apps = pick(/^application_info/);
  if (!sess) return [];
  const col = (t, ...names) => names.find((n) => t.columns.includes(n));
  const name = new Map();
  if (apps) {
    const idc = col(apps, "row_id", "id"), nc = col(apps, "app_name", "package_name");
    if (idc && nc) for (const r of db.rows(apps.name)) name.set(r[idc], r[nc]);
  }
  const S = { id: col(sess, "row_id", "id"), s: col(sess, "start_time"), e: col(sess, "end_time"), off: col(sess, "end_zone_offset", "start_zone_offset"), app: col(sess, "app_info_id") };
  if (!S.id || !S.s || !S.e) throw fail("broken");
  const byParent = new Map();
  if (stages) {
    const T = { p: col(stages, "parent_key"), s: col(stages, "stage_start_time", "start_time"), e: col(stages, "stage_end_time", "end_time"), k: col(stages, "stage_type") };
    if (T.p && T.s && T.e && T.k) for (const r of db.rows(stages.name)) {
      const list = byParent.get(r[T.p]) || [];
      list.push(r);
      byParent.set(r[T.p], list);
      r.$ = T;
    }
  }
  const out = [];
  for (const r of db.rows(sess.name)) {
    const src = String(name.get(r[S.app]) ?? r[S.app] ?? ""), off = mins(r[S.off]);
    const kids = byParent.get(r[S.id]) || [];
    if (!kids.length) { out.push({ s: ms(r[S.s]), e: ms(r[S.e]), k: "asleep", src, off }); continue; }
    for (const k of kids) {
      const kind = HC[k[k.$.k]] ?? "asleep";
      out.push({ s: ms(k[k.$.s]), e: ms(k[k.$.e]), k: kind, src, off });
    }
  }
  return out.filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e));
}

const head = async (blob, n) => new Uint8Array(await blob.slice(0, n).arrayBuffer());
const starts = (b, s) => [...s].every((c, i) => b[i] === c.charCodeAt(0));

/* 一个文件 → { kind, nights, samples }。progress(0..1) */
export async function readSleep(file, progress = () => {}) {
  const top = await head(file, 16);
  let kind, samples;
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
      samples = await appleSamples(file.stream(), file.size, progress);
    }
  } catch (e) {
    throw e.code ? e : fail(/zip|sqlite|method/i.test(e.message) ? "broken" : "unknown");
  }
  const nights = [...nightsOf(samples).values()];
  if (!nights.length) throw fail("nosleep");
  progress(1);
  return { kind, nights, samples: samples.length };
}
