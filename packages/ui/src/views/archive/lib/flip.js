/* Carried from V0.2 (sibian-os src/lib/flip.js) for 档案馆's view: the pure parts the view reads. Reading tape/flip records is the app's logic's (flipsOf, flipOf left out). */
/* 图文稿：一份演示文稿（PDF、PPTX）挂在一条录音上，每一页配上讲这一页时说的话。
   档案馆用；纯函数，Node 里测得了（test/flip.test.mjs）。
   - 素材：arc/block { kind: "deck", title, take, pages, files: [文稿], file/type/size/w/h（第一页的封面） }，links [那一场, 那段录音]
     （通用附件只认第一个链接是那一场的记录，server/files.py 的 attach_claim；封面照档案馆的图片按指纹另存）。
   - 翻页记录 tape/flip：links [那段录音]，body { deck, flips: [[t, n], …], end, src }。t 是从录音开头算的毫秒（和转写句子同一把尺），
     n 是第几页（从 1 起），0 是这一段没有对着哪一页（问答、换人）；end 是这一份讲完的时刻。一条是完整的一份，后签的为准；
     只认录的人和 mayFill 名单上的人（这一场的主办、记录员、签的那一刻在任的城的协调者）签的。src：auto 以前机器排的（#502 起不再签，照旧读）、hand 人点「保存」签的、live 现场记的。
   每页讲了哪几句是读的时候算的：每段收落在 [t, 下一段的 t) 里的句子。 */

export const FLIPS_MAX = 2000;
export const SRCS = ["auto", "hand", "live"];
const whole = (v) => Number.isInteger(v) && v >= 0;

/* 一条翻页记录的内容洗干净：时刻严格递增、页码在 0 到 pages 之间、相邻同一页的并掉；结尾在最后一段之后。不成形回 null */
export function cleanFlip(body, pages) {
  if (!body || !Array.isArray(body.flips)) return null;
  const out = [];
  for (const f of body.flips.slice(0, FLIPS_MAX)) {
    if (!Array.isArray(f) || !whole(f[0]) || !whole(f[1]) || f[1] > pages) continue;
    const last = out[out.length - 1];
    if (last && (f[0] <= last[0] || f[1] === last[1])) continue;
    out.push([f[0], f[1]]);
  }
  if (!out.length || !whole(body.end) || body.end <= out[out.length - 1][0]) return null;
  return { flips: out, end: body.end, src: SRCS.includes(body.src) ? body.src : "auto" };
}

/* 句子分进每一段：secs 照翻页的先后，每段 { k, n, t0, t1, idx（句子的序号）, again（这一页又翻回来讲） }；
   missing 是一次都没翻到的页（没放的页，阅读页收在最后「其余 {n} 页」）。segs 按时刻排好 */
export function sections(segs, flip, pages) {
  if (!flip) return { secs: [], missing: [] };
  const fs = flip.flips;
  const secs = fs.map(([t0, n], k) => ({ k, n, t0, t1: k + 1 < fs.length ? fs[k + 1][0] : flip.end, idx: [], again: false }));
  let j = 0;
  segs.forEach((s, i) => {
    while (j + 1 < secs.length && s.t >= secs[j + 1].t0) j++;
    if (s.t >= secs[j].t0 && s.t < secs[j].t1) secs[j].idx.push(i);
  });
  const seen = new Set();
  for (const s of secs) if (s.n) { s.again = seen.has(s.n); seen.add(s.n); }
  const missing = [];
  for (let n = 1; n <= pages; n++) if (!seen.has(n)) missing.push(n);
  return { secs, missing };
}

/* 句子之间接什么：转写在 120 字处硬切，常切在词中间（「decentral」「ized version」）。前一句够长、后一句小写开头、
   拼起来是这条录音里出现过的词，就直接接上；标点开头的也直接接；汉字、假名、全角标点前后不加空格（韩文按词分写、泰文用空格断句，照样加）；别的加一个空格 */
const TIGHT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff01-\uff60]/u;
/* 两段文字接起来中间要不要空格（译文之间、译文和原文之间也用它） */
export const gapOf = (a, b) => (!a || !b || TIGHT.test(a.slice(-1)) || TIGHT.test(b[0]) ? "" : " ");
export function joins(segs) {
  const count = new Map();
  for (const s of segs) for (const w of s.text.match(/[A-Za-z]+/g) || []) { const k = w.toLowerCase(); count.set(k, (count.get(k) || 0) + 1); }
  const n = (w) => count.get(w.toLowerCase()) || 0;
  return segs.map((s, i) => {
    if (!i) return "";
    const prev = segs[i - 1].text;
    if (/^[.,;:!?…，。、；：！？]/.test(s.text) || !gapOf(prev, s.text)) return "";
    const a = /([A-Za-z]+)$/.exec(prev), b = /^([a-z]+)/.exec(s.text);
    if (a && b && prev.length >= 60 && n(a[1] + b[1]) > 0 && !(n(a[1]) > 3 && n(b[1]) > 3)) return "";
    return " ";
  });
}

/* 一段的句子接成段落：停顿两秒以上另起一段。回 [{ t（这一段第一句的时刻）, list（句子序号） }] */
export function paragraphs(segs, idx, pause = 2000) {
  const out = [];
  let cur = null, end = -Infinity;
  for (const i of idx) {
    const s = segs[i];
    if (!cur || s.t - end >= pause) { cur = { t: s.t, list: [] }; out.push(cur); }
    cur.list.push(i);
    end = Math.max(end, s.t + (s.d || 0));
  }
  return out;
}

/* ---------- 建议（#502）：编辑翻页时在本机算，画成虚线，不签记录（lib/flip-edit.ts 的 suggest） ----------
   每页文字和「这一句连同后面两句」的词做 TF-IDF 余弦，只许往后翻（一次最多跳过三页、跳一页扣分）的动态规划。
   拿「The Future Is Tradable」两份文稿量过（test/flip.test.mjs）：只有幻灯片上看得见的字时 32 页里 22 页误差在 30 秒内，
   带演讲者备注时 26 页；所以只当建议，由人采用。一个词都对不上（跨语言、整份是图）就没有建议，不按时长平均分 */
const STOP = new Set(("the a an and or of to in on for is are was were be been it its this that these those with as at by from we you i me my they them he she " +
  "our your their there here so but if not no yes do does did done have has had can will would could should just like um uh yeah okay ok right one two " +
  "what which who how when where than then also about into more most very really kind sort thing things going get got make made say said know think want " +
  "see look let well now all some any much many way lot").split(" "));
export function words(s) {
  const out = [];
  for (const w of String(s || "").toLowerCase().match(/[a-z0-9]+/g) || []) if (w.length > 2 && !STOP.has(w)) out.push(w);
  for (const run of String(s || "").match(/[\p{Script=Han}]+/gu) || []) for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  return out;
}
const WIN = 3, SKIP = 0.8, CHANGE = 0.05, JUMP = 3;
/* 词的 TF-IDF 向量（单位长）：df 是每个词出现在几份里，N 是一共几份 */
function vecOf(ws, df, N) {
  const c = new Map();
  for (const w of ws) c.set(w, (c.get(w) || 0) + 1);
  let z = 0;
  for (const [w, k] of c) { const x = k * Math.log(N / (1 + (df.get(w) || 0))); c.set(w, x); z += x * x; }
  z = Math.sqrt(z) || 1;
  for (const [w, x] of c) c.set(w, x / z);
  return c;
}
const dot = (a, b) => { let s = 0; for (const [w, x] of a) s += x * (b.get(w) || 0); return s; };

/* 选讲的时段：每一页和这一段里最像的那几句（这一句连同后面两句）的余弦，取所有页的平均，挑分最高的那一段（议程里这位讲者讲的那一段）。
   只在最高分比第二名高出三成以上时才挑：同一位讲者讲两场、题目重合（「The Future Is Tradable」那两场就是），按词分不清，宁可不挑。
   spans：[{ t0, t1 }]；拿不准、对不上（跨语言、整份是图）回 -1 */
export function bestSpan(texts, segs, spans) {
  const pages = texts.map(words).filter((p) => p.length);
  if (!pages.length || !spans.length) return -1;
  const sents = segs.map((s) => words(s.text)), all = [...pages, ...sents], df = new Map();
  for (const d of all) for (const w of new Set(d)) df.set(w, (df.get(w) || 0) + 1);
  const P = pages.map((p) => vecOf(p, df, all.length)), W = sents.map((_, i) => vecOf(sents.slice(i, i + WIN).flat(), df, all.length));
  const score = spans.map((x) => {
    const idx = [];
    segs.forEach((s, i) => { if (s.t >= x.t0 && s.t < x.t1) idx.push(i); });
    return idx.length ? P.reduce((acc, p) => acc + Math.max(...idx.map((i) => dot(p, W[i]))), 0) / P.length : 0;
  });
  const order = score.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
  return order[0][0] > 0 && (order.length < 2 || order[0][0] >= 1.3 * order[1][0]) ? order[0][1] : -1;
}

/* texts：每页的文字；segs：这一份讲的那一段句子（按时刻排好，{ t, d, text }）。回 { flips: [[t, n]], end }；没有页、没有句子、一个词都对不上回 null */
export function draft(texts, segs) {
  const m = texts.length, n = segs.length;
  if (!m || !n) return null;
  const end = segs[n - 1].t + Math.max(1000, segs[n - 1].d || 0);
  const docs = texts.map(words), sent = segs.map((s) => words(s.text));
  const df = new Map(), N = m + n;
  for (const d of [...docs, ...sent]) for (const w of new Set(d)) df.set(w, (df.get(w) || 0) + 1);
  const P = docs.map((d) => vecOf(d, df, N));
  const sim = sent.map((_, i) => { const v = vecOf(sent.slice(i, i + WIN).flat(), df, N); return P.map((p) => dot(v, p)); });
  if (!sim.some((row) => row.some((x) => x > 0))) return null;
  const f = Array.from({ length: n }, () => new Float64Array(m).fill(-Infinity)), back = Array.from({ length: n }, () => new Int32Array(m));
  for (let j = 0; j < m; j++) f[0][j] = sim[0][j] - SKIP * j;
  for (let i = 1; i < n; i++) for (let j = 0; j < m; j++) {
    let best = f[i - 1][j], arg = j;
    for (let k = Math.max(0, j - JUMP - 1); k < j; k++) { const c = f[i - 1][k] - CHANGE - SKIP * (j - k - 1); if (c > best) { best = c; arg = k; } }
    f[i][j] = best + sim[i][j]; back[i][j] = arg;
  }
  let j = 0;
  for (let k = 1; k < m; k++) if (f[n - 1][k] - SKIP * (m - 1 - k) > f[n - 1][j] - SKIP * (m - 1 - j)) j = k;
  const path = new Array(n);
  for (let i = n - 1; i >= 0; i--) { path[i] = j; if (i) j = back[i][j]; }
  const flips = [];
  path.forEach((p, i) => { if (!flips.length || flips[flips.length - 1][1] !== p + 1) flips.push([segs[i].t, p + 1]); });
  return { flips, end };
}
