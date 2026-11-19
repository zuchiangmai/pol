/* 席位的画法：半圆，一个点一个人，按他算在哪种观点上色（颜色位 → live.css 的 s0…s4，未定是 u）。
   全场页、活动页的回看、策展里那一行画的是同一份；怎么排在 lib/live-views.ts 的 hemicycle，这里只拼 SVG。
   ring：给我的席位画一圈墨色（只在本机画，placed.mine 是从我自己的化名算的）。 */
import { hemicycle, type Placed, UNDECIDED } from "./lib/live-views.ts";

const ENTITY: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ENTITY[c]);

/** 一块席位、一种观点用哪个颜色的类 */
export const slotClass = (slot: number) => (slot >= 0 && slot <= 4 ? `s${slot}` : "u");

export function seatsSvg(placed: Placed, { ring = false, label = "" }: { ring?: boolean; label?: string } = {}): string {
  const h = hemicycle(placed.total);
  const r = h.r.toFixed(1);
  let out = "";
  let at = 0;
  for (const b of placed.seats) {
    /* 我坐在我那一块的正中 */
    const mine = ring && placed.mine !== null && b.key === placed.mine ? at + Math.floor(b.n / 2) : -1;
    for (let k = 0; k < b.n && at < h.seats.length; k++, at++) {
      const s = h.seats[at];
      const x = s.x.toFixed(1);
      const y = s.y.toFixed(1);
      out += `<circle class="${b.key === UNDECIDED ? "u" : slotClass(b.slot)}" cx="${x}" cy="${y}" r="${r}"/>`;
      if (at === mine) out += `<circle class="me" cx="${x}" cy="${y}" r="${(h.r + 3.6).toFixed(1)}"/>`;
    }
  }
  return `<svg class="lv-hemi" viewBox="0 0 ${h.w} ${h.h}" role="img" aria-label="${esc(label)}">${out}</svg>`;
}

/** 小比例带：各种观点（和未定）此刻的人数，一格的宽度就是人数 */
export const miniHtml = (placed: Placed): string =>
  `<span class="lv-mini" aria-hidden="true">${placed.seats
    .filter((b) => b.n > 0)
    .map((b) => `<i class="${b.key === UNDECIDED ? "u" : slotClass(b.slot)}" style="flex:${b.n}"></i>`)
    .join("")}</span>`;
