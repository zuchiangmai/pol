import { randomFrom, type Spot } from "./motion.ts";

export const SIDE = 140;

const PATHS = {
  lock: "M40 60V44A30 30 0 0 1 100 44V60H108Q118 60 118 70V120Q118 130 108 130H32Q22 130 22 120V70Q22 60 32 60ZM54 60H86V44A16 16 0 0 0 54 44Z",
  heart: "M70 124C20 88 8 62 18 38C28 16 56 16 70 40C84 16 112 16 122 38C132 62 120 88 70 124Z",
  moon: "M88 14A58 58 0 1 0 126 92A48 48 0 0 1 88 14Z",
  flask: "M52 12H88V20H82V56L116 112Q122 128 104 128H36Q18 128 24 112L58 56V20H52Z",
  drop: "M70 10Q116 66 112 90A42 42 0 0 1 28 90Q24 66 70 10Z",
  body: "M70 4A17 17 0 1 1 69.9 4ZM50 44H90Q112 44 112 66V92H99V66H94V136H75V96H65V136H46V66H41V92H28V66Q28 44 50 44Z",
  jump: "M70 6L116 54H88V94H52V54H24ZM16 112H124V130H16Z",
  wheel: "M70 10A60 60 0 1 1 69.9 10ZM70 26A44 44 0 1 0 70.1 26ZM70 54A16 16 0 1 1 69.9 54Z",
  grip: "M12 50H30V90H12ZM34 34H54V106H34ZM54 60H86V80H54ZM86 34H106V106H86ZM110 50H128V90H110Z",
  bowl: "M10 66H130Q126 126 88 128V134H52V128Q14 126 10 66ZM44 14H54V52H44ZM65 6H75V52H65ZM86 14H96V52H86Z",
  book: "M12 26Q44 14 66 30V122Q44 106 12 118ZM74 30Q96 14 128 26V118Q96 106 74 122Z",
} as const;

export type Shape = keyof typeof PATHS;

const kept = new Map<string, readonly Spot[]>();

export function spread(points: readonly Spot[], n: number): Spot[] {
  if (!points.length) return [];
  const mid = SIDE / 2;
  const angle = (p: Spot): number => Math.atan2(p.y - mid, p.x - mid);
  const round = [...points].sort((a, b) => angle(a) - angle(b));
  return Array.from({ length: n }, (_, i) => round[Math.floor((i * round.length) / n)] ?? { x: mid, y: mid });
}

export function shapeOf(g: CanvasRenderingContext2D, name: Shape, n: number): readonly Spot[] {
  const key = `${name} ${n}`;
  const had = kept.get(key);
  if (had) return had;
  const path = new Path2D(PATHS[name]);
  const step = Math.max(3, Math.sqrt((SIDE * SIDE * 0.2) / n));
  const inside: Spot[] = [];
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  for (let y = step / 2; y < SIDE; y += step)
    for (let x = step / 2; x < SIDE; x += step) if (g.isPointInPath(path, x, y, "evenodd")) inside.push({ x, y });
  g.restore();
  const out = spread(inside, n);
  kept.set(key, out);
  return out;
}

export const starsOf = (n: number): { x: number; y: number; size: number; turn: number }[] => {
  const next = randomFrom(11);
  return Array.from({ length: n }, () => ({ x: next(), y: next(), size: 0.5 + next(), turn: next() * Math.PI * 2 }));
};
