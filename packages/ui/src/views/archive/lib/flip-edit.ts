/* 编辑翻页（#502）：在讲稿上点一句话放一页。纯函数，界面在 src/apps/archive/deck-edit.tsx，测试在 test/flip-edit.test.ts。
   编辑时按句子的序号记，不按毫秒：开始那句（start）、结束那句（endIdx，这一份讲完以后的第一句，等于句子总数就是讲到最后），
   每页从哪一句开始（marks，[句子序号, 页码] 按序号排好，一句最多一页；页码 0 是从这句起无幻灯片）。
   开始那句没有页时，这一份从无幻灯片讲起。保存时换回一条翻页记录（toFlip），交给档案馆的 saveFlip 洗一遍再签。
   建议（suggest）是本机按幻灯片的字和讲稿的词算的（lib/flip.js 的 draft），不签记录；只留没放的、有字的、和那几句有相同词的、
   和已放的页先后不矛盾的。 */
import { draft, words } from "./flip.js";

export type Seg = { t: number; d?: number; text: string };
export type Mark = [number, number];
export type EditState = { start: number; endIdx: number; marks: Mark[] };
export type Flip = { flips: [number, number][]; end: number };
export type Suggestion = { i: number; n: number; hits: [number, number][] };

/** 开头不早于 t 的第一句的序号（没有就是句子总数） */
export function iOf(segs: Seg[], t: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (segs[m].t < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** 讲到最后一句时的结尾：最后一句说完（至少一秒） */
export const tailOf = (segs: Seg[]): number => (segs.length ? segs[segs.length - 1].t + Math.max(1000, segs[segs.length - 1].d || 0) : 1);

const sorted = (marks: Mark[]): Mark[] => [...marks].sort((a, b) => a[0] - b[0]);
export const markAt = (st: EditState, i: number): Mark | undefined => st.marks.find((m) => m[0] === i);

/** 一条翻页记录换成编辑的样子：时刻挪到它后面第一句的开头，挤在同一句上的后签的为准。没有句子回 null */
export function fromFlip(segs: Seg[], flip: Flip): EditState | null {
  if (!segs.length || !flip.flips.length) return null;
  const start = Math.min(segs.length - 1, iOf(segs, flip.flips[0][0]));
  const byIdx = new Map<number, number>();
  flip.flips.forEach(([t, n], k) => {
    const i = Math.max(start, Math.min(segs.length - 1, iOf(segs, t)));
    if (k === 0 && n === 0) return;
    byIdx.set(i, n);
  });
  /* 好几条挤到同一句上（时刻不在句子开头、那几句后来改空了、补转写换过）时只留后签的那一页：一句前面只能放一页，
     编辑里一句一条标记；挤掉的页回到没放的那几页里，要的话再放一次 */
  /* 开始那句标着无幻灯片，等于没有页 */
  if (byIdx.get(start) === 0) byIdx.delete(start);
  const marks = sorted([...byIdx.entries()]);
  const last = marks.length ? marks[marks.length - 1][0] : start;
  const endIdx = Math.min(segs.length, Math.max(iOf(segs, flip.end), last + 1, start + 1));
  return { start, endIdx, marks: marks.filter((m) => m[0] < endIdx) };
}

/** 编辑的样子换回翻页记录的内容：开始那句起，每一页从它那句的开头；结尾是结束那句的开头（讲到最后就是最后一句说完） */
export function toFlip(segs: Seg[], st: EditState): Flip {
  const first = markAt(st, st.start);
  const flips: [number, number][] = [[segs[st.start].t, first ? first[1] : 0]];
  for (const [i, n] of st.marks) if (i > st.start) flips.push([segs[i].t, n]);
  return { flips, end: st.endIdx < segs.length ? segs[st.endIdx].t : tailOf(segs) };
}

export const sameFlip = (a: Flip, b: Flip): boolean =>
  a.end === b.end && a.flips.length === b.flips.length && a.flips.every((f, k) => f[0] === b.flips[k][0] && f[1] === b.flips[k][1]);

/** 已经放进去的页（不算无幻灯片） */
export const placedOf = (st: EditState): Set<number> => new Set(st.marks.filter((m) => m[1] > 0).map((m) => m[1]));

/** 把第 n 页（0 是无幻灯片）放在第 i 句前面：这句原来有页的换掉。时段外的句子放不进去 */
export function place(st: EditState, i: number, n: number): EditState {
  if (i < st.start || i >= st.endIdx) return st;
  return { ...st, marks: sorted([...st.marks.filter((m) => m[0] !== i), [i, n]]) };
}

export const remove = (st: EditState, i: number): EditState => ({ ...st, marks: st.marks.filter((m) => m[0] !== i) });

/** 一页的标记提前（d = -1）或推后（d = 1）一句：不出时段、不撞上另一页 */
export function canMove(st: EditState, i: number, d: number): boolean {
  const j = i + d;
  return !!markAt(st, i) && j >= st.start && j < st.endIdx && !markAt(st, j);
}
export function move(st: EditState, i: number, d: number): EditState {
  if (!canMove(st, i, d)) return st;
  return { ...st, marks: sorted(st.marks.map((m): Mark => (m[0] === i ? [i + d, m[1]] : m))) };
}

/** 开始提前、推后一句：开始那句上的页跟着挪（推后时后一句上也有页就挪不动；提前时前面不会有页） */
export function canStart(st: EditState, d: number): boolean {
  if (d < 0) return st.start > 0;
  const j = st.start + 1;
  return j < st.endIdx && !(markAt(st, st.start) && markAt(st, j));
}
export function moveStart(st: EditState, d: number): EditState {
  if (!canStart(st, d)) return st;
  const j = st.start + d;
  return { ...st, start: j, marks: st.marks.map((m): Mark => (m[0] === st.start ? [j, m[1]] : m)) };
}

/** 结束提前一句：至少留住开始那句和最后一页的那句；推后一句：到最后一句为止 */
export function canEnd(st: EditState, d: number, total: number): boolean {
  if (d > 0) return st.endIdx < total;
  const last = st.marks.length ? st.marks[st.marks.length - 1][0] : st.start;
  return st.endIdx - 1 > Math.max(st.start, last);
}
export const moveEnd = (st: EditState, d: number, total: number): EditState => (canEnd(st, d, total) ? { ...st, endIdx: st.endIdx + d } : st);

/** 待放入默认的那一页：上一次放入的页之后第一张没放的；没有就是页码最小的没放的；都放了回 null */
export function nextPick(st: EditState, pages: number, last: number): number | null {
  const placed = placedOf(st);
  for (let n = last + 1; n <= pages; n++) if (!placed.has(n)) return n;
  for (let n = 1; n <= pages; n++) if (!placed.has(n)) return n;
  return null;
}

/** 一句话里和这一页相同的词在哪几段（字符的起止）：拉丁字母、数字按词，汉字按相邻两字（和 lib/flip.js 的 words 一样） */
export function hitsOf(page: Set<string>, text: string): [number, number][] {
  const on = new Uint8Array(text.length);
  for (const m of text.matchAll(/[A-Za-z0-9]+/g)) {
    const w = m[0].toLowerCase();
    if (page.has(w) && words(w).length) on.fill(1, m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(/\p{Script=Han}+/gu)) {
    for (let k = 0; k + 1 < m[0].length; k++) if (page.has(m[0].slice(k, k + 2))) on.fill(1, m.index + k, m.index + k + 2);
  }
  const out: [number, number][] = [];
  for (let k = 0; k < on.length; k++) {
    if (!on[k]) continue;
    const a = k;
    while (k < on.length && on[k]) k++;
    out.push([a, k]);
  }
  return out;
}

/** 打开编辑时算一次：时段里的句子交给 draft 排一份，换成句子序号，只留有字、和这一句连同后面两句有相同词的页 */
export function suggest(texts: string[], segs: Seg[], start: number, endIdx: number): Suggestion[] {
  const span = segs.slice(start, endIdx);
  const got = draft(texts, span) as Flip | null;
  if (!got) return [];
  const pageWords = texts.map((x) => new Set<string>(words(x)));
  const out: Suggestion[] = [];
  for (const [t, n] of got.flips) {
    const k = iOf(span, t);
    const pw = pageWords[n - 1];
    if (!pw?.size || k >= span.length) continue;
    const near = span.slice(k, k + 3).flatMap((s) => words(s.text));
    if (!near.some((w) => pw.has(w))) continue;
    out.push({ i: start + k, n, hits: hitsOf(pw, span[k].text) });
  }
  return out;
}

/** 现在还该画的建议：那一页没放、那句上没有页、在时段里、没被忽略，和已放的页先后不矛盾
    （页码比它小的放在更后面的句子上，或者页码比它大的放在更前面的句子上，就是矛盾） */
export function liveSuggestions(all: Suggestion[], st: EditState, ignored: Set<number>): Suggestion[] {
  const placed = placedOf(st);
  return all.filter(
    (s) =>
      !ignored.has(s.n) &&
      !placed.has(s.n) &&
      !markAt(st, s.i) &&
      s.i >= st.start &&
      s.i < st.endIdx &&
      !st.marks.some(([j, m]) => m > 0 && ((m < s.n && j > s.i) || (m > s.n && j < s.i))),
  );
}
