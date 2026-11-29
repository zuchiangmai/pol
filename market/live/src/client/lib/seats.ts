const W = 328;
const H = 182;
const R = 148;

interface Hemicycle {
  readonly w: number;
  readonly h: number;
  readonly r: number;
  readonly seats: readonly { readonly x: number; readonly y: number }[];
}

/** `n` seats in rows of a half circle. */
export function hemicycle(n: number): Hemicycle {
  const N = Math.max(0, Math.floor(n));
  const cx = W / 2;
  const cy = H - 15;
  if (!N) return { w: W, h: H, r: 0, seats: [] };
  const few = N < 8;
  const rows = few ? 1 : Math.max(2, Math.round(Math.sqrt(N / 4)));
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
        per[i] = (per[i] ?? 0) + 1;
        rest--;
      }
    });
  const seats: { a: number; r: number; x: number; y: number }[] = [];
  radii.forEach((r, i) => {
    const k = per[i] ?? 0;
    for (let j = 0; j < k; j++) {
      const a = Math.PI - (Math.PI * (j + 0.5)) / k;
      seats.push({ a, r, x: cx + r * Math.cos(a), y: cy - r * Math.sin(a) });
    }
  });
  seats.sort((p, q) => q.a - p.a || p.r - q.r);
  const tight = Math.min(gap, ...per.map((k, i) => (k ? (Math.PI * (radii[i] ?? 0)) / k : gap)));
  return { w: W, h: H, r: tight * 0.39, seats: seats.map((s) => ({ x: s.x, y: s.y })) };
}

/** The class of a block of seats or of a view: its colour slot (live.css s0…s4), else undecided. */
export const slotClass = (slot: number): string => (slot >= 0 && slot <= 4 ? `s${slot}` : "u");
