const CELL = 2;
const PACE = 0.5;
const SWEEP = 0.9;
const STRAY = 0.3;
const LIFE: readonly [number, number] = [1, 1.4];
const LAST = SWEEP + STRAY + LIFE[1];

interface Grain {
  x: number;
  y: number;
  color: string;
  from: number;
  life: number;
  drift: number;
  rise: number;
  sway: number;
  left: boolean;
}

export function grainsOf(pixels: Uint8ClampedArray, side: number, random: () => number): Grain[] {
  const out: Grain[] = [];
  for (let row = 0; row < side; row++)
    for (let col = 0; col < side; col++) {
      const i = (row * side + col) * 4;
      const solid = (pixels[i + 3] ?? 0) / 255;
      if (!solid) continue;
      const near = 0.65 * (col / side) + 0.35 * (1 - row / side);
      out.push({
        x: col * CELL,
        y: row * CELL,
        color: `rgb(${pixels[i]} ${pixels[i + 1]} ${pixels[i + 2]} / ${solid})`,
        from: (1 - near) * SWEEP + random() * STRAY,
        life: LIFE[0] + random() * (LIFE[1] - LIFE[0]),
        drift: 14 + random() * 34,
        rise: 16 + random() * 38,
        sway: random() * Math.PI * 2,
        left: false,
      });
    }
  return out;
}

export function placeOf(
  g: Pick<Grain, "x" | "y" | "drift" | "rise" | "sway" | "life">,
  age: number,
): [x: number, y: number, alpha: number, size: number] {
  const k = Math.min(1, age / g.life);
  const go = k * k * (3 - 2 * k) * 0.6 + k * 0.4;
  const wave = (Math.sin(g.sway + age * 3) - Math.sin(g.sway)) * 5 * k;
  return [g.x + g.drift * go + wave, g.y - g.rise * go + wave * 0.4, 1 - k * k, CELL * (1 - 0.55 * k)];
}

function sheet(size: number, sharp: number): CanvasRenderingContext2D | null {
  const canvas = document.createElement("canvas");
  canvas.width = size * sharp;
  canvas.height = size * sharp;
  const ctx = canvas.getContext("2d", { willReadFrequently: sharp < 1 });
  ctx?.scale(sharp, sharp);
  return ctx;
}

export function dissolve(canvas: HTMLCanvasElement, picture: HTMLImageElement, size: number, done: () => void): (() => void) | null {
  if (!picture.complete || !picture.naturalWidth) return null;
  const ctx = canvas.getContext("2d");
  const small = sheet(size, 1 / CELL);
  const sharp = Math.min(2, window.devicePixelRatio || 1);
  const rest = sheet(size, sharp);
  if (!ctx || !small || !rest) return null;
  const side = size / CELL;
  let pixels: Uint8ClampedArray;
  try {
    small.drawImage(picture, 0, 0, size, size);
    pixels = small.getImageData(0, 0, side, side).data;
    rest.drawImage(picture, 0, 0, size, size);
  } catch {
    return null;
  }
  const grains = grainsOf(pixels, side, Math.random);
  const wide = canvas.offsetWidth;
  const high = canvas.offsetHeight;
  const padX = (wide - size) / 2;
  const padY = high - size;
  canvas.width = wide * sharp;
  canvas.height = high * sharp;
  ctx.scale(sharp, sharp);
  ctx.translate(padX, padY);
  const draw = (s: number) => {
    ctx.clearRect(-padX, -padY, wide, high);
    for (const g of grains)
      if (!g.left && s >= g.from) {
        g.left = true;
        rest.clearRect(g.x, g.y, CELL, CELL);
      }
    ctx.globalAlpha = 1;
    if (s < SWEEP + STRAY) ctx.drawImage(rest.canvas, 0, 0, size, size);
    for (const g of grains) {
      const age = s - g.from;
      if (age < 0 || age >= g.life) continue;
      const [x, y, alpha, dot] = placeOf(g, age);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = g.color;
      ctx.fillRect(x, y, dot, dot);
    }
  };
  let began: number | null = null;
  let frame = 0;
  const step = (ms: number) => {
    began ??= ms;
    const s = ((ms - began) / 1000) * PACE;
    if (s >= LAST) return done();
    draw(s);
    frame = requestAnimationFrame(step);
  };
  draw(0);
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
