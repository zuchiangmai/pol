const CELL = 4;
const FULL = 184;
const LAST = 2.35;
const VEIL = 0.84;
const PULL = 4.2;
const STARS = [
  [255, 244, 214],
  [214, 226, 255],
  [255, 255, 255],
] as const;

interface Spark {
  x: number;
  y: number;
  toX: number;
  toY: number;
  from: readonly [number, number, number];
  to: readonly [number, number, number];
  size: number;
  beat: number;
  gone: number;
}

interface Area {
  x: number;
  y: number;
  size: number;
}

const clamp = (v: number): number => Math.min(1, Math.max(0, v));
const mix = (a: number, b: number, k: number): number => a + (b - a) * k;

export function sparksOf(pixels: Uint8ClampedArray, side: number, at: Area, wide: number, high: number, random: () => number): Spark[] {
  const out: Spark[] = [];
  const unit = at.size / side;
  const reach = Math.hypot(wide, high) * 0.62;
  for (let row = 0; row < side; row++)
    for (let col = 0; col < side; col++) {
      const i = (row * side + col) * 4;
      if ((pixels[i + 3] ?? 0) < 128) continue;
      const own = [pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0] as const;
      const star = STARS[Math.floor(random() * STARS.length)] ?? STARS[0];
      const angle = Math.atan2(row - side / 2, col - side / 2) + (random() - 0.5) * 0.9;
      const far = reach * (0.12 + 0.88 * Math.sqrt(random()));
      const x = at.x + (col + 0.5) * unit;
      const y = at.y + (row + 0.5) * unit;
      out.push({
        x,
        y,
        toX: x + Math.cos(angle) * far,
        toY: y + Math.sin(angle) * far,
        from: own,
        to: [mix(own[0], star[0], 0.75), mix(own[1], star[1], 0.75), mix(own[2], star[2], 0.75)],
        size: 0.7 + random() ** 3 * 1.9,
        beat: random() * Math.PI * 2,
        gone: 1.5 + random() * (LAST - 1.5),
      });
    }
  return out;
}

export const veilAt = (s: number): number => VEIL * clamp(s / 0.35) * clamp((LAST - s) / 0.75);

function draw(ctx: CanvasRenderingContext2D, sparks: readonly Spark[], s: number, wide: number, high: number): void {
  ctx.clearRect(0, 0, wide, high);
  ctx.globalAlpha = veilAt(s);
  ctx.fillStyle = "rgb(14 17 38)";
  ctx.fillRect(0, 0, wide, high);
  const now = 1 - Math.exp(-PULL * s);
  const ago = 1 - Math.exp(-PULL * Math.max(0, s - 0.05));
  const turned = clamp((s - 0.15) / 0.7);
  ctx.lineCap = "round";
  for (const p of sparks) {
    const lit = clamp((p.gone - s) / 0.5) * mix(1, 0.6 + 0.4 * Math.sin(s * 7 + p.beat), clamp((s - 0.6) / 0.4));
    if (lit <= 0) continue;
    ctx.globalAlpha = lit;
    ctx.strokeStyle = `rgb(${mix(p.from[0], p.to[0], turned)} ${mix(p.from[1], p.to[1], turned)} ${mix(p.from[2], p.to[2], turned)})`;
    ctx.lineWidth = mix(CELL * 1.2, p.size * 2, clamp(s / 0.45));
    ctx.beginPath();
    ctx.moveTo(mix(p.x, p.toX, ago), mix(p.y, p.toY, ago));
    ctx.lineTo(mix(p.x, p.toX, now) + 0.01, mix(p.y, p.toY, now));
    ctx.stroke();
  }
}

function pixelsOf(picture: HTMLImageElement, side: number): Uint8ClampedArray | null {
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(picture, 0, 0, side, side);
    return ctx.getImageData(0, 0, side, side).data;
  } catch {
    return null;
  }
}

export function scatter(canvas: HTMLCanvasElement, picture: HTMLImageElement, at: Area, done: () => void): (() => void) | null {
  if (typeof canvas.showPopover !== "function" || !picture.complete || !picture.naturalWidth) return null;
  const pixels = pixelsOf(picture, FULL / CELL);
  const ctx = canvas.getContext("2d");
  if (!pixels || !ctx) return null;
  const wide = window.innerWidth;
  const high = window.innerHeight;
  const sharp = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = wide * sharp;
  canvas.height = high * sharp;
  ctx.scale(sharp, sharp);
  canvas.showPopover();
  const sparks = sparksOf(pixels, FULL / CELL, at, wide, high, Math.random);
  let began: number | null = null;
  let frame = 0;
  const step = (ms: number) => {
    began ??= ms;
    const s = (ms - began) / 1000;
    if (s >= LAST) return done();
    draw(ctx, sparks, s, wide, high);
    frame = requestAnimationFrame(step);
  };
  draw(ctx, sparks, 0, wide, high);
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
