// What V0.2's live view read from src/lib/live-views.ts. Placing people among the views and when to ask the
// city's AI are the app's side (market/live/src/place.ts); the views' order, their thoughts and the agreed
// thought are shared with it through the contract. The seats' drawing, hemicycle, is V0.2's as it was.
export { agreed, type Placed, seatOrder, thoughtsOf, UNDECIDED } from "@pol/app-kit/views/live";

/* ---------- 席位：半圆，一个点一个人，各种观点按次序从左到右各占一块 ---------- */
export type Hemicycle = { w: number; h: number; r: number; seats: { x: number; y: number }[] };
/** n 个席位排成半圆的几排：返回画布的宽高、点的半径和每个席位的圆心（从左到右、同一个角度的里排在前） */
export function hemicycle(n: number): Hemicycle {
  const N = Math.max(0, Math.floor(n));
  const W = 328;
  const H = 182;
  const R = 148;
  const cx = W / 2;
  const cy = H - 15;
  if (!N) return { w: W, h: H, r: 0, seats: [] };
  /* 人少（不到 8 个）只坐一排，靠里一些：两排各一两个人会上下叠成一摞，坐最外一排又隔得太开，都看不出是半圆 */
  const few = N < 8;
  const rows = few ? 1 : Math.max(2, Math.round(Math.sqrt(N / 4)));
  /* 排与排隔 27；人多了排数多，隔得再密，最里一排的半径也不小于 36 */
  const gap = few ? 27 : Math.min(27, (R - 36) / (rows - 1));
  const radii = few ? [R - 2 * gap] : Array.from({ length: rows }, (_, i) => R - (rows - 1 - i) * gap);
  const sum = radii.reduce((a, b) => a + b, 0);
  const raw = radii.map((r) => (N * r) / sum);
  const per = raw.map(Math.floor);
  let rest = N - per.reduce((a, b) => a + b, 0);
  raw
    .map((x, i): [number, number] => [x - Math.floor(x), i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .forEach(([, i]) => {
      if (rest > 0) {
        per[i]++;
        rest--;
      }
    });
  const seats: { a: number; r: number; x: number; y: number }[] = [];
  radii.forEach((r, i) => {
    for (let k = 0; k < per[i]; k++) {
      const a = Math.PI - (Math.PI * (k + 0.5)) / per[i];
      seats.push({ a, r, x: cx + r * Math.cos(a), y: cy - r * Math.sin(a) });
    }
  });
  seats.sort((p, q) => q.a - p.a || p.r - q.r);
  /* 点的大小：排与排的间隔、同一排里最挤的那一排相邻两个的间隔，取小的那个的四成 */
  const tight = Math.min(gap, ...per.map((k, i) => (k ? (Math.PI * radii[i]) / k : gap)));
  return { w: W, h: H, r: tight * 0.39, seats: seats.map((s) => ({ x: s.x, y: s.y })) };
}
