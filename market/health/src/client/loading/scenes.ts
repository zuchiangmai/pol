import {
  clamp,
  ease,
  flyAt,
  type Grain,
  gatherAt,
  grainsOf,
  gridOf,
  LEVELS,
  mix,
  nightLevel,
  type Slot,
  type Spot,
  swell,
} from "./motion.ts";
import { type Shape, SIDE, shapeOf, starsOf } from "./shapes.ts";
import type { Ink, Scene } from "./stage.ts";

type G = CanvasRenderingContext2D;

export interface Leaving extends Scene {
  leaving(s: number): (g: G, k: number, ink: Ink) => void;
}

const TAU = Math.PI * 2;
const SHADES = 5;
const SPARK = 0.82;

const dot = (g: G, { x, y }: Spot, r: number): void => {
  g.moveTo(x + r, y);
  g.arc(x, y, r, 0, TAU);
};

export function ripple(slots: readonly Slot[]): Leaving {
  const dots = gridOf(slots);
  const lift = slots.some((s) => s.h > 60) ? 3 : 1;
  const paint = (g: G, s: number, ink: Ink, fade: number): void => {
    g.fillStyle = ink.main;
    const shades: Spot[][] = Array.from({ length: SHADES }, () => []);
    for (const d of dots) shades[Math.min(SHADES - 1, Math.floor(swell(d, s) * SHADES))]?.push(d);
    shades.forEach((list, i) => {
      const z = i / (SHADES - 1);
      g.globalAlpha = (0.16 + 0.6 * z) * fade;
      g.beginPath();
      for (const d of list) dot(g, { x: d.x, y: d.y + Math.sin(d.x * 0.03 - s * 2) * lift }, mix(0.9, 2.1, swell(d, s)));
      g.fill();
    });
  };
  return {
    paint: (g, s, ink) => paint(g, s, ink, 1),
    leaving: (s) => (g, k, ink) => paint(g, s + k * 0.6, ink, 1 - ease(k * 2)),
  };
}

export const both = (a: Leaving, b: Leaving): Leaving => ({
  paint(g, s, ink) {
    a.paint(g, s, ink);
    b.paint(g, s, ink);
  },
  leaving(s) {
    const [first, second] = [a.leaving(s), b.leaving(s)];
    return (g, k, ink) => {
      first(g, k, ink);
      second(g, k, ink);
    };
  },
});

const GRAINS = 420;
const FULL = 1.5;

export function gather(shapes: readonly Shape[], place: Slot, slots: readonly Slot[], n = GRAINS): Leaving {
  const grains = grainsOf(n);
  const seats = gridOf(slots, n);
  const scale = Math.min(FULL, place.w / (SIDE + 10), place.h / (SIDE + 10));
  const left = place.x + (place.w - SIDE * scale) / 2;
  const top = place.y + (place.h - SIDE * scale) / 2;
  const small = Math.min(1, 0.55 + scale * 0.45);
  const fromAt = (g: G, s: number): Spot[] => {
    const points = shapes.map((x) => shapeOf(g, x, n));
    return grains.map((d, i) => {
      const p = gatherAt(points, { ...d, lag: d.lag * Math.min(1, scale) }, i, s);
      return { x: left + p.x * scale, y: top + p.y * scale };
    });
  };
  const paint = (g: G, at: (i: number, d: Grain) => Spot, fade: number, ink: Ink): void => {
    for (const spark of [false, true]) {
      g.fillStyle = spark ? ink.spark : ink.main;
      for (const deep of [false, true]) {
        g.globalAlpha = (deep ? 0.92 : 0.66) * fade;
        g.beginPath();
        grains.forEach((d, i) => {
          if (d.seat > SPARK === spark && d.lag > 0.5 === deep) dot(g, at(i, d), (1.3 + d.lag * 1.1) * small);
        });
        g.fill();
      }
    }
  };
  return {
    paint(g, s, ink) {
      const spots = fromAt(g, s);
      paint(g, (i) => spots[i] ?? place, 1, ink);
    },
    leaving(s) {
      let spots: Spot[] | null = null;
      return (g, k, ink) => {
        spots ??= fromAt(g, s);
        const from = spots;
        paint(
          g,
          (i, d) => flyAt(from[i] ?? place, seats[Math.floor(d.seat * seats.length)] ?? from[i] ?? place, d, k),
          0.85 * (1 - ease(k * 1.7 - 0.6)),
          ink,
        );
      };
    },
  };
}

const BLOCKS = 24;
const TRACK = 112;
const TALL = 250;
const TRACK_TOP = 146;
const PAD = 20;
const stars = starsOf(46);

function sky(g: G, { x, y, w, h }: Slot, s: number, ink: Ink): void {
  const tall = h >= TALL;
  const track = Math.min(TRACK, h * 0.66);
  const top = y + (tall ? TRACK_TOP : (h - track) / 2);
  g.fillStyle = "#ffffff";
  for (const d of stars) {
    g.globalAlpha = 0.2 + 0.55 * Math.abs(Math.sin(s * 0.9 + d.turn));
    g.beginPath();
    dot(g, { x: x + d.x * w, y: y + d.y * (tall ? TRACK_TOP : h) }, d.size);
    g.fill();
  }
  if (tall) {
    const along = (s / 9 + 0.12) % 1;
    const moon = { x: x + PAD + along * (w - 2 * PAD), y: y + 112 - Math.sin(along * Math.PI) * 66 };
    const near = ease(Math.min(along, 1 - along) * 10);
    const glow = g.createRadialGradient(moon.x, moon.y, 8, moon.x, moon.y, 42);
    glow.addColorStop(0, "rgb(255 233 184 / .34)");
    glow.addColorStop(1, "rgb(255 233 184 / 0)");
    g.globalAlpha = near;
    g.fillStyle = glow;
    g.beginPath();
    dot(g, moon, 42);
    g.fill();
    g.fillStyle = "#ffe9b8";
    g.beginPath();
    g.arc(moon.x, moon.y, 14, 0.35, 0.35 + Math.PI * 1.28);
    g.quadraticCurveTo(moon.x + 1, moon.y - 1, moon.x + 14 * Math.cos(0.35), moon.y + 14 * Math.sin(0.35));
    g.fill();
  }
  const wide = (w - 2 * PAD) / BLOCKS;
  const high = (track / TRACK) * 22;
  g.globalAlpha = 0.8;
  for (let i = 0; i < BLOCKS; i++) {
    const level = nightLevel(i / BLOCKS, s);
    g.fillStyle = ink.stages[clamp(Math.round(level), 0, LEVELS - 1)] ?? ink.main;
    g.beginPath();
    g.roundRect(x + PAD + i * wide, top + (level * track) / LEVELS, wide - 1.5, high, Math.min(5, high / 3));
    g.fill();
  }
}

const BAR = 9;

function bars(g: G, slots: readonly Slot[], s: number, fade: number): void {
  for (const strong of [false, true]) {
    g.globalAlpha = (strong ? 0.5 : 0.3) * fade;
    g.beginPath();
    for (const { x, y, w, h } of slots) {
      const n = Math.max(1, Math.floor(w / BAR));
      for (let i = 0; i < n; i++) {
        const z = 0.5 + 0.5 * Math.sin(s * 2 - i * 0.42 + y * 0.02);
        if (z > 0.5 !== strong) continue;
        const tall = Math.max(3, h * mix(0.3, 1, z));
        g.roundRect(x + i * BAR, y + (h > 60 ? h - tall : (h - tall) / 2), BAR - 4, tall, Math.min(2.5, tall / 2));
      }
    }
    g.fill();
  }
}

export function night(hero: Slot | null, slots: readonly Slot[]): Leaving {
  return {
    paint(g, s, ink) {
      if (hero) sky(g, hero, s, ink);
      g.fillStyle = ink.main;
      bars(g, slots, s, 1);
    },
    leaving: (s) => (g, k, ink) => {
      g.fillStyle = ink.main;
      bars(g, slots, s + k * 0.6, 1 - ease(k * 2));
    },
  };
}

const PLACES = [0, 1, 2];
const COLS = 4;
const ROWS = 6;

export function digits(): Scene {
  const grains = grainsOf(PLACES.length * COLS * ROWS);
  return {
    paint(g, s, ink) {
      g.fillStyle = ink.main;
      grains.forEach((d, i) => {
        const place = Math.floor(i / (COLS * ROWS));
        const col = Math.floor((i % (COLS * ROWS)) / ROWS);
        const z = 0.5 + 0.5 * Math.sin(s * 4 - (place * COLS + col) * 0.55 + d.turn);
        g.globalAlpha = 0.12 + 0.75 * z * z;
        g.beginPath();
        dot(g, { x: 2 + place * 18 + col * 3.6, y: 2 + (i % ROWS) * 3.6 }, 1.35);
        g.fill();
      });
    },
  };
}
