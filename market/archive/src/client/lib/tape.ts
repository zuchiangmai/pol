// A recording as the page draws it (V0.2's lib/tape.js, the parts the archive
// reads): its wave, its length, where a moment falls among its files, who spoke.

import type { ArcTape, ArcTapePart } from "../../model.ts";

type T = (s: string, v?: Record<string, unknown>) => string;

/** Who spoke: their name when they were given one, else 「说话人 1」. */
export const speaker = (tp: ArcTape, sp: string, t: T): string => (sp ? (tp.names.get(sp) ?? t("说话人 {sp}", { sp })) : "");

/** Which file a moment (milliseconds from the start) falls in, and where in it. */
export function locate(tp: ArcTape, ms: number): { readonly part: ArcTapePart; readonly at: number } | null {
  for (const p of tp.parts) if (ms < p.t0 + p.dur) return { part: p, at: Math.max(0, ms - p.t0) };
  const last = tp.parts[tp.parts.length - 1];
  return last ? { part: last, at: last.dur } : null;
}

/** A length written as 12:31 or 1:12:08. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}

/** The wave: the loudness of every file joined, pressed into n bars from 0 to 1. */
export function bars(tp: ArcTape, n = 120): number[] {
  const lv = tp.parts.map((p) => p.lv.padEnd(Math.round(p.dur / 1000), "0")).join("");
  if (!lv) return [];
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * lv.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * lv.length) / n));
    let m = 0;
    for (let j = a; j < b; j++) m = Math.max(m, Number(lv[j]));
    out.push(m / 9);
  }
  return out;
}
