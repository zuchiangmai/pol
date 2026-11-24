// Procedural island-city geometry and Canvas2D drawing routines for pol's bamboo-copter descent.

import { BRONZE, BRONZE_DARK, CLAY, OLIVE_LIGHT, type Palette, SEA, SEA_LIGHT } from "./palette.ts";
import type { Where } from "./storage.ts";

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const ease = {
  out: (k: number): number => 1 - (1 - k) ** 3,
  inOut: (k: number): number => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2),
  in: (k: number): number => k * k * k,
};

export const clamp = (v: number, min = 0, max = 1): number => Math.min(max, Math.max(min, v));
export const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

/** Mulberry32 deterministic PRNG seeded per city. */
export function createRng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ten civic landmarks encircling the central plaza, styled in pol's architectural palette. */
const CIVIC_BUILDINGS: readonly { readonly kind: string; readonly c: string }[] = [
  { kind: "tholos", c: "#2A3B33" },
  { kind: "stele", c: "#DCE3E8" },
  { kind: "stoa", c: "#C8643C" },
  { kind: "temple", c: "#E8DCC2" },
  { kind: "house", c: "#D8A444" },
  { kind: "twin", c: "#1F6F6B" },
  { kind: "theatre", c: "#4E1F2B" },
  { kind: "gate", c: "#1D3B6A" },
  { kind: "acropolis", c: "#4B5A2A" },
  { kind: "seal", c: "#12263A" },
];

export interface WindowCell {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly t: number;
}

export interface Building {
  readonly x: number;
  readonly y: number;
  readonly s: number;
  readonly kind: string;
  readonly c: string;
  w: number;
  h: number;
  readonly phase: number;
  readonly wins: WindowCell[];
  readonly garden: number[];
  readonly pub: boolean;
}

export interface Cloud {
  x: number;
  readonly y: number;
  readonly s: number;
  readonly v: number;
  readonly parts: readonly (readonly [number, number, number])[];
}

export interface Scene {
  readonly W: number;
  readonly H: number;
  readonly unit: number;
  readonly horizon: number;
  readonly cx: number;
  readonly cy: number;
  readonly R: number;
  readonly tilt: number;
  readonly buildings: Building[];
  readonly clouds: Cloud[];
  readonly stars: readonly (readonly [number, number, number, number])[];
  readonly hills: readonly (readonly (readonly [number, number])[])[];
  readonly shimmer: readonly (readonly [number, number, number])[];
  readonly birds: [number, number, number][];
}

/** Projects polar island coordinates (radius, angle) onto the foreshortened ground ellipse. */
export function groundPoint(sc: Scene, radius: number, angle: number): { readonly x: number; readonly y: number } {
  return { x: sc.cx + radius * Math.cos(angle), y: sc.cy + radius * Math.sin(angle) * sc.tilt };
}

/** Builds the deterministic island-city layout for the current viewport and target city. */
export function buildScene(W: number, H: number, at: Where): Scene {
  const portrait = H > W;
  const horizon = H * (portrait ? 0.4 : 0.47);
  const tilt = portrait ? 0.55 : 0.34;
  const band = H * 0.025;
  const R = Math.min(W * (portrait ? 0.62 : 0.46), (H * 0.97 - horizon - band) / (2.4 * tilt));
  const buildings: Building[] = [];
  const clouds: Cloud[] = [];
  const stars: [number, number, number, number][] = [];
  const hills: [number, number][][] = [];
  const shimmer: [number, number, number][] = [];
  const birds: [number, number, number][] = [];

  const sc: Scene = {
    W,
    H,
    unit: R / 260,
    horizon,
    cx: W / 2,
    cy: horizon + band + R * tilt * 1.2,
    R,
    tilt,
    buildings,
    clouds,
    stars,
    hills,
    shimmer,
    birds,
  };

  const r = createRng(at.seed);
  const depthScale = (y: number): number => sc.unit * (0.62 + 0.62 * clamp((y - (sc.cy - R * tilt)) / (2 * R * tilt)));

  const place = (rad: number, angle: number, kind: string, c: string, pub: boolean): void => {
    const p = groundPoint(sc, rad, angle);
    const s = depthScale(p.y) * (pub ? 1.35 : 1);
    const outer = rad / R;
    const b: Building = { x: p.x, y: p.y, s, kind, c, pub, phase: r() * TAU, w: 0, h: 0, wins: [], garden: [] };
    if (kind === "tower") {
      b.w = (9 + r() * 9) * s;
      b.h = (30 + r() * 78) * s * (0.7 + 0.6 * outer);
      const cols = Math.max(2, Math.round(b.w / (4.4 * s)));
      const rows = Math.floor((b.h - 8 * s) / (6.2 * s));
      const cw = b.w / cols;
      for (let i = 0; i < rows; i++) {
        if (i % 5 === 3) {
          b.garden.push(b.y - 5 * s - i * 6.2 * s);
          continue;
        }
        for (let j = 0; j < cols; j++) {
          b.wins.push({ x: b.x - b.w / 2 + j * cw + cw * 0.27, y: b.y - 6 * s - i * 6.2 * s - 3 * s, w: cw * 0.46, h: 3 * s, t: r() });
        }
      }
    } else {
      b.w = (kind === "stoa" ? 44 : kind === "theatre" ? 40 : 22) * s;
      b.h = (kind === "sail" ? 34 + r() * 30 : kind === "leaf" ? 22 + r() * 10 : 26) * s;
    }
    buildings.push(b);
  };

  // Ring the central plaza evenly, leaving the southern sightline open toward the landing spot.
  CIVIC_BUILDINGS.forEach((p, i) => {
    place(R * 0.37, (-90 + (i + 0.5) * (360 / CIVIC_BUILDINGS.length)) * DEG, p.kind, p.c, true);
  });

  // Pre-order all residential lots from the seed so city growth only appends buildings without reshuffling.
  const lots: { readonly rad: number; readonly a: number; readonly kind: string }[] = [];
  const ringCounts = [10, 14, 18, 22] as const;
  [0.53, 0.67, 0.81, 0.95].forEach((rf, k) => {
    const n = ringCounts[k] ?? 10;
    for (let i = 0; i < n; i++) {
      const a = ((i + r() * 0.7) / n) * TAU + k * 0.37;
      const q = r();
      const kind = q < 0.58 ? "tower" : q < 0.72 ? "sail" : q < 0.86 ? "leaf" : "shrine";
      const rad = R * rf * (0.97 + r() * 0.06);
      const front = Math.abs((((a % TAU) + TAU) % TAU) - Math.PI / 2) < 0.2;
      if (!front) lots.push({ rad, a, kind });
    }
  });
  const order = lots.map((l, i) => ({ l, k: r(), i })).sort((a, b) => a.k - b.k);
  const take = Math.min(order.length, 28 + at.grow);
  for (const { l } of order.slice(0, take)) place(l.rad, l.a, l.kind, "", false);
  buildings.sort((a, b) => a.y - b.y);

  for (let i = 0; i < 8; i++) {
    const parts: [number, number, number][] = [];
    const n = 4 + Math.floor(r() * 4);
    for (let j = 0; j < n; j++) parts.push([(j - n / 2) * 14 + r() * 8, -r() * 10, 10 + r() * 12]);
    clouds.push({ x: r() * W, y: horizon * (0.1 + r() * 0.62), s: (0.6 + r() * 0.9) * Math.max(1, sc.unit), v: 3 + r() * 7, parts });
  }
  for (let i = 0; i < 120; i++) stars.push([r() * W, r() * horizon * 0.92, 0.5 + r() * 1.2, r() * TAU]);
  for (const hh of [0.09, 0.05]) {
    const p1 = r() * TAU;
    const p2 = r() * TAU;
    const p3 = r() * TAU;
    const pts: [number, number][] = [];
    for (let x = -10; x <= W + 20; x += 10) {
      const n = (Math.sin(x * 0.006 + p1) + 0.5 * Math.sin(x * 0.017 + p2) + 0.25 * Math.sin(x * 0.041 + p3)) / 1.75;
      pts.push([x, horizon - (0.35 + 0.65 * (n * 0.5 + 0.5)) * H * hh]);
    }
    hills.push(pts);
  }
  for (let i = 0; i < 70; i++) shimmer.push([r() * W, horizon + r() * (H - horizon), r() * TAU]);
  for (let i = 0; i < 4; i++) birds.push([r() * W, horizon * (0.28 + r() * 0.25), r() * TAU]);
  return sc;
}

export function drawSky(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number): void {
  const gr = g.createLinearGradient(0, 0, 0, sc.horizon);
  gr.addColorStop(0, P.sky[0]);
  gr.addColorStop(0.62, P.sky[1]);
  gr.addColorStop(1, P.sky[2]);
  g.fillStyle = gr;
  g.fillRect(0, 0, sc.W, sc.horizon + 2);
  if (P.night) {
    for (const [x, y, s, ph] of sc.stars) {
      g.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.9 + ph));
      g.fillStyle = "#DDE7F3";
      g.fillRect(x, y, s, s);
    }
    g.globalAlpha = 1;
  }
  const sx = P.night ? sc.W * 0.22 : sc.W * 0.78;
  const sy = sc.horizon * (P.night ? 0.28 : 0.34);
  const sr = 20 * Math.max(1, sc.unit);
  const halo = g.createRadialGradient(sx, sy, sr * 0.6, sx, sy, sr * 4);
  halo.addColorStop(0, P.night ? "rgba(232,238,247,.18)" : "rgba(255,246,220,.55)");
  halo.addColorStop(1, "rgba(255,246,220,0)");
  g.fillStyle = halo;
  g.fillRect(sx - sr * 4, sy - sr * 4, sr * 8, sr * 8);
  g.fillStyle = P.sun;
  g.beginPath();
  g.arc(sx, sy, sr, 0, TAU);
  g.fill();
  if (P.night) {
    g.fillStyle = P.sky[0];
    g.beginPath();
    g.arc(sx + sr * 0.45, sy - sr * 0.2, sr * 0.9, 0, TAU);
    g.fill();
  }
}

export function drawClouds(g: CanvasRenderingContext2D, sc: Scene, P: Palette, dt: number): void {
  for (const c of sc.clouds) {
    c.x += c.v * dt;
    if (c.x - 90 * c.s > sc.W) c.x = -90 * c.s;
    g.globalAlpha = P.cloudA * (0.55 + 0.45 * (c.y / sc.horizon));
    g.fillStyle = P.cloud;
    g.beginPath();
    for (const [dx, dy, rr] of c.parts) {
      g.moveTo(c.x + dx * c.s + rr * c.s, c.y + dy * c.s);
      g.arc(c.x + dx * c.s, c.y + dy * c.s, rr * c.s, 0, TAU);
    }
    g.fill();
  }
  g.globalAlpha = 1;
}

export function drawBirds(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number, dt: number): void {
  if (P.night) return;
  g.strokeStyle = P.mark;
  g.globalAlpha = 0.45;
  g.lineWidth = 1.2;
  for (const b of sc.birds) {
    b[0] += 14 * dt;
    if (b[0] > sc.W + 30) b[0] = -30;
    const y = b[1] + Math.sin(t * 0.7 + b[2]) * 6;
    const flap = Math.sin(t * 7 + b[2]) * 3;
    g.beginPath();
    g.moveTo(b[0] - 5, y - flap);
    g.lineTo(b[0], y);
    g.lineTo(b[0] + 5, y - flap);
    g.stroke();
  }
  g.globalAlpha = 1;
}

export function drawSeaAndIsland(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number): void {
  sc.hills.forEach((pts, i) => {
    g.fillStyle = P.hills[i] ?? P.hills[0];
    g.beginPath();
    g.moveTo(-10, sc.horizon + 2);
    for (const [x, y] of pts) g.lineTo(x, y);
    g.lineTo(sc.W + 20, sc.horizon + 2);
    g.fill();
  });
  g.fillStyle = P.sea;
  g.fillRect(0, sc.horizon, sc.W, sc.H - sc.horizon);
  g.fillStyle = P.night ? "rgba(143,193,234,.25)" : "rgba(255,255,255,.55)";
  for (const [x, y, ph] of sc.shimmer) {
    const a = Math.sin(t * 1.3 + ph);
    if (a < 0.2) continue;
    g.globalAlpha = a * 0.9;
    g.fillRect(x, y, 6 + 10 * ((y - sc.horizon) / (sc.H - sc.horizon)), 1);
  }
  g.globalAlpha = 1;

  const { cx, cy, R, tilt } = sc;
  g.fillStyle = P.rim;
  g.beginPath();
  g.ellipse(cx, cy + 7 * sc.unit, R * 1.2, R * tilt * 1.2, 0, 0, TAU);
  g.fill();
  g.fillStyle = P.land;
  g.beginPath();
  g.ellipse(cx, cy, R * 1.2, R * tilt * 1.2, 0, 0, TAU);
  g.fill();

  g.strokeStyle = P.ring;
  g.lineWidth = 1;
  for (const rf of [0.22, 0.45, 0.6, 0.74, 0.88, 1.05]) {
    g.beginPath();
    g.ellipse(cx, cy, R * rf, R * rf * tilt, 0, 0, TAU);
    g.stroke();
  }
  g.globalAlpha = 0.6;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + 15 * DEG;
    const p = groundPoint(sc, R * 0.22, a);
    const q = groundPoint(sc, R * 1.12, a);
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.lineTo(q.x, q.y);
    g.stroke();
  }
  g.globalAlpha = 1;

  g.fillStyle = P.night ? "#162230" : "#F7F4EC";
  g.beginPath();
  g.ellipse(cx, cy, R * 0.22, R * 0.22 * tilt, 0, 0, TAU);
  g.fill();
  g.strokeStyle = P.shade;
  g.stroke();
  g.fillStyle = CLAY;
  g.beginPath();
  g.ellipse(cx, cy, 3.2 * sc.unit, 3.2 * sc.unit * tilt, 0, 0, TAU);
  g.fill();
}

export function drawTraffic(g: CanvasRenderingContext2D, sc: Scene, P: Palette, t: number, p: number): void {
  const rings = [0.45, 0.6, 0.74, 0.88] as const;
  const n = Math.floor(6 + 30 * p);
  for (let i = 0; i < n; i++) {
    const rf = rings[i % 4] ?? 0.45;
    const dir = i % 2 ? 1 : -1;
    const a0 = i * 2.39996 + t * dir * (0.12 + 0.05 * (i % 3));
    g.fillStyle = i % 3 ? (P.night ? SEA_LIGHT : SEA) : P.lit;
    for (let k = 0; k < 4; k++) {
      const q = groundPoint(sc, sc.R * rf, a0 - dir * k * 0.018);
      g.globalAlpha = (1 - k / 4) * (P.night ? 0.95 : 0.6);
      g.beginPath();
      g.arc(q.x, q.y, 1.4 * sc.unit * (1 - k * 0.15), 0, TAU);
      g.fill();
    }
  }
  g.globalAlpha = 1;
}

/** Draws the twelve plaza altars that light up with a golden beam as boot progresses. */
export function drawAltars(g: CanvasRenderingContext2D, sc: Scene, P: Palette, lit: readonly number[], now: number): void {
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU - Math.PI / 2;
    const q = groundPoint(sc, sc.R * 0.16, a);
    const u = sc.unit;
    const litAt = lit[i] ?? 0;
    const on = litAt > 0;
    const age = on ? (now - litAt) / 900 : 0;
    g.fillStyle = P.night ? "#26384C" : "#E4DCCB";
    g.fillRect(q.x - 2.4 * u, q.y - 4 * u, 4.8 * u, 4 * u);
    if (!on) continue;
    const pulse = 1 + 1.6 * Math.max(0, 1 - age);
    const glow = g.createRadialGradient(q.x, q.y - 4 * u, 0, q.x, q.y - 4 * u, 10 * u * pulse);
    glow.addColorStop(0, "rgba(242,196,90,.75)");
    glow.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = glow;
    g.fillRect(q.x - 10 * u * pulse, q.y - 14 * u * pulse, 20 * u * pulse, 20 * u * pulse);
    const beam = g.createLinearGradient(0, q.y - 4 * u, 0, q.y - 4 * u - 70 * u * pulse);
    beam.addColorStop(0, `rgba(242,196,90,${0.45 * Math.min(1, pulse - 0.6)})`);
    beam.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = beam;
    g.fillRect(q.x - 1.2 * u, q.y - 4 * u - 70 * u * pulse, 2.4 * u, 70 * u * pulse);
    g.fillStyle = P.lit;
    g.fillRect(q.x - 1.3 * u, q.y - 5.5 * u, 2.6 * u, 1.8 * u);
  }
}

export function drawBuilding(g: CanvasRenderingContext2D, b: Building, P: Palette, t: number, p: number): void {
  const { x, y, s, w, h } = b;
  switch (b.kind) {
    case "tower": {
      g.fillStyle = P.marble;
      g.fillRect(x - w / 2, y - h, w, h);
      g.fillStyle = P.shade;
      g.fillRect(x + w * 0.16, y - h, w * 0.34, h);
      g.fillRect(x - w * 0.36, y - h - 3 * s, w * 0.72, 3 * s);
      g.fillStyle = OLIVE_LIGHT;
      for (const gy of b.garden) g.fillRect(x - w / 2 - 1.5 * s, gy - 2.4 * s, w + 3 * s, 2.4 * s);
      g.fillStyle = P.win;
      g.beginPath();
      for (const wi of b.wins) if (wi.t >= p) g.rect(wi.x, wi.y, wi.w, wi.h);
      g.fill();
      g.fillStyle = P.lit;
      g.beginPath();
      for (const wi of b.wins) if (wi.t < p) g.rect(wi.x, wi.y, wi.w, wi.h);
      g.fill();
      g.strokeStyle = P.shade;
      g.lineWidth = Math.max(0.6, 0.8 * s);
      g.beginPath();
      g.moveTo(x, y - h - 3 * s);
      g.lineTo(x, y - h - 12 * s);
      g.stroke();
      if (P.night && Math.sin(t * 3 + b.phase) > 0.6) {
        g.fillStyle = "#F08A78";
        g.fillRect(x - s, y - h - 13 * s, 2 * s, 2 * s);
      }
      return;
    }
    case "sail": {
      g.strokeStyle = P.shade;
      g.lineWidth = Math.max(0.8, s);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y - h);
      g.stroke();
      const open = Math.abs(Math.cos(t * 1.4 + b.phase));
      g.strokeStyle = P.night ? "#8FA8C2" : "#FFFFFF";
      g.lineWidth = Math.max(1, 1.6 * s);
      g.beginPath();
      g.ellipse(x, y - h * 0.78, Math.max(0.6, 7 * s * open), h * 0.2, 0, 0, TAU);
      g.stroke();
      return;
    }
    case "leaf": {
      g.strokeStyle = P.shade;
      g.lineWidth = Math.max(0.8, 1.2 * s);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y - h);
      g.stroke();
      for (let i = 0; i < 3; i++) {
        const ly = y - h + i * 6 * s;
        const dir = i % 2 ? 1 : -1;
        g.fillStyle = P.night ? "#1D3550" : "#2B4867";
        g.beginPath();
        g.moveTo(x, ly);
        g.lineTo(x + dir * 9 * s, ly - 3 * s);
        g.lineTo(x + dir * 10 * s, ly + 1 * s);
        g.lineTo(x, ly + 3 * s);
        g.fill();
      }
      return;
    }
    case "shrine": {
      g.fillStyle = P.shade;
      g.fillRect(x - 10 * s, y - 2 * s, 20 * s, 2 * s);
      g.fillStyle = P.marble;
      for (let i = 0; i < 4; i++) g.fillRect(x - 8 * s + i * 5 * s, y - 12 * s, 2 * s, 10 * s);
      g.beginPath();
      g.moveTo(x - 10 * s, y - 12 * s);
      g.lineTo(x, y - 17 * s);
      g.lineTo(x + 10 * s, y - 12 * s);
      g.fill();
      return;
    }
  }
  drawCivicBuilding(g, b, P);
}

function drawCivicBuilding(g: CanvasRenderingContext2D, b: Building, P: Palette): void {
  const { x, y, s, c } = b;
  const cols = (x0: number, n: number, gap: number, top: number, fill: string): void => {
    g.fillStyle = fill;
    for (let i = 0; i < n; i++) g.fillRect(x0 + i * gap, y - top, 2.2 * s, top - 2 * s);
  };
  g.fillStyle = P.shade;
  g.fillRect(x - 13 * s, y - 2 * s, 26 * s, 2 * s);
  switch (b.kind) {
    case "tholos":
      cols(x - 10 * s, 6, 4 * s, 16 * s, P.marble);
      g.fillStyle = c;
      g.beginPath();
      g.ellipse(x, y - 16 * s, 12 * s, 9 * s, 0, Math.PI, TAU);
      g.fill();
      g.fillRect(x - 12 * s, y - 17 * s, 24 * s, 2 * s);
      break;
    case "stele":
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(x - 6 * s, y - 2 * s);
      g.lineTo(x - 6 * s, y - 24 * s);
      g.arc(x, y - 24 * s, 6 * s, Math.PI, TAU);
      g.lineTo(x + 6 * s, y - 2 * s);
      g.fill();
      g.fillStyle = "#2E3E4E";
      g.globalAlpha = 0.5;
      for (let i = 0; i < 5; i++) g.fillRect(x - 3.5 * s, y - 22 * s + i * 3.4 * s, 7 * s, 0.9 * s);
      g.globalAlpha = 1;
      break;
    case "stoa":
      g.fillStyle = P.shade;
      g.fillRect(x - 22 * s, y - 2 * s, 44 * s, 2 * s);
      cols(x - 20 * s, 9, 4.8 * s, 13 * s, P.marble);
      g.fillStyle = c;
      g.fillRect(x - 22 * s, y - 17 * s, 44 * s, 4 * s);
      break;
    case "temple":
      cols(x - 11 * s, 6, 4.3 * s, 15 * s, P.marble);
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(x - 13 * s, y - 15 * s);
      g.lineTo(x, y - 23 * s);
      g.lineTo(x + 13 * s, y - 15 * s);
      g.fill();
      g.strokeStyle = "#4A3620";
      g.lineWidth = Math.max(0.6, 0.7 * s);
      g.stroke();
      break;
    case "twin":
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(x - 10 * s, y - 2 * s);
      g.lineTo(x - 2 * s, y - 30 * s);
      g.lineTo(x - 1 * s, y - 2 * s);
      g.fill();
      g.fillStyle = P.marble;
      g.beginPath();
      g.moveTo(x + 10 * s, y - 2 * s);
      g.lineTo(x + 2 * s, y - 30 * s);
      g.lineTo(x + 1 * s, y - 2 * s);
      g.fill();
      break;
    case "theatre":
      g.strokeStyle = c;
      g.lineWidth = 3 * s;
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.ellipse(x, y - 3 * s, (9 + i * 6) * s, (4 + i * 3) * s, 0, Math.PI, TAU);
        g.stroke();
      }
      g.fillStyle = P.marble;
      g.fillRect(x - 6 * s, y - 4 * s, 12 * s, 2 * s);
      break;
    case "gate":
      g.fillStyle = c;
      g.fillRect(x - 11 * s, y - 24 * s, 22 * s, 22 * s);
      g.fillStyle = P.night ? "#0C1622" : "#E9E2D2";
      g.beginPath();
      g.moveTo(x - 5 * s, y - 2 * s);
      g.lineTo(x - 5 * s, y - 12 * s);
      g.arc(x, y - 12 * s, 5 * s, Math.PI, TAU);
      g.lineTo(x + 5 * s, y - 2 * s);
      g.fill();
      g.fillStyle = BRONZE;
      g.fillRect(x - 11 * s, y - 26 * s, 22 * s, 2 * s);
      break;
    case "acropolis": {
      g.fillStyle = c;
      g.beginPath();
      g.ellipse(x, y - 2 * s, 15 * s, 10 * s, 0, Math.PI, TAU);
      g.fill();
      const top = y - 11 * s;
      g.fillStyle = P.marble;
      for (let i = 0; i < 4; i++) g.fillRect(x - 7.6 * s + i * 4.4 * s, top - 9 * s, 2 * s, 9 * s);
      g.fillStyle = CLAY;
      g.beginPath();
      g.moveTo(x - 9.5 * s, top - 9 * s);
      g.lineTo(x, top - 15 * s);
      g.lineTo(x + 9.5 * s, top - 9 * s);
      g.fill();
      break;
    }
    case "house":
      g.fillStyle = P.marble;
      g.fillRect(x - 10 * s, y - 16 * s, 20 * s, 14 * s);
      g.fillStyle = CLAY;
      g.beginPath();
      g.moveTo(x - 12 * s, y - 16 * s);
      g.lineTo(x, y - 24 * s);
      g.lineTo(x + 12 * s, y - 16 * s);
      g.fill();
      g.fillStyle = c;
      g.fillRect(x - 3.5 * s, y - 11 * s, 7 * s, 9 * s);
      g.fillStyle = P.night ? P.lit : "#F2C45A";
      g.fillRect(x - 3.5 * s, y - 11 * s, 3 * s, 9 * s);
      break;
    case "seal":
      g.fillStyle = c;
      g.fillRect(x - 6 * s, y - 34 * s, 12 * s, 32 * s);
      g.fillStyle = CLAY;
      g.beginPath();
      g.arc(x, y - 28 * s, 4.2 * s, 0, TAU);
      g.fill();
      g.strokeStyle = BRONZE;
      g.lineWidth = 1.2 * s;
      g.beginPath();
      g.arc(x, y - 28 * s, 6 * s, 0, TAU);
      g.stroke();
      break;
  }
}

/** Draws the descending person wearing a spinning bamboo-copter, trailing scarf, and glowing key. */
export function drawFlyer(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  t: number,
  tilt: number,
  key: number,
  wind: number,
): void {
  g.save();
  g.translate(x, y);
  g.rotate(tilt);
  g.scale(s, s);
  g.lineCap = "round";
  g.lineJoin = "round";

  for (let i = 8; i >= 1; i--) {
    const u = i / 8;
    const v = (i - 1) / 8;
    const pt = (k: number, idx: number): readonly [number, number] => [
      1 + k * 14 + Math.sin(t * 7 - idx * 0.8) * k * 3,
      -2 - k * 11 * wind + Math.cos(t * 6 - idx) * k * 2,
    ];
    const [x1, y1] = pt(v, i - 1);
    const [x2, y2] = pt(u, i);
    g.strokeStyle = SEA;
    g.lineWidth = 3.4 * (1 - v * 0.6);
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
  }

  for (const [hx, ph] of [
    [-2.6, 0],
    [2.6, 1.3],
  ] as const) {
    const a = Math.sin(t * 2.4 + ph) * 0.18;
    const fx = hx + Math.sin(a) * 11;
    const fy = 11 + Math.cos(a) * 11;
    g.strokeStyle = "#2B3A48";
    g.lineWidth = 3.2;
    g.beginPath();
    g.moveTo(hx, 11);
    g.lineTo(fx, fy);
    g.stroke();
    g.strokeStyle = "#9E4526";
    g.lineWidth = 3.6;
    g.beginPath();
    g.moveTo(fx - 0.5, fy + 0.6);
    g.lineTo(fx + 1.6, fy + 0.8);
    g.stroke();
  }

  g.fillStyle = CLAY;
  g.beginPath();
  g.moveTo(-5.5, -1);
  g.quadraticCurveTo(0, -3, 5.5, -1);
  g.lineTo(7.5, 12);
  g.quadraticCurveTo(0, 14, -7.5, 12);
  g.closePath();
  g.fill();
  g.strokeStyle = BRONZE;
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(-6.4, 5);
  g.lineTo(6.4, 5);
  g.stroke();

  const sway = Math.sin(t * 2) * 1;
  g.strokeStyle = "#A9502F";
  g.lineWidth = 2.6;
  g.beginPath();
  g.moveTo(-5, 1);
  g.lineTo(-11, 7 - sway);
  g.stroke();
  g.beginPath();
  g.moveTo(5, 1);
  g.lineTo(11, 7 + sway);
  g.stroke();
  g.fillStyle = "#E9C7A2";
  g.beginPath();
  g.arc(-11.4, 7.6 - sway, 1.6, 0, TAU);
  g.arc(11.4, 7.6 + sway, 1.6, 0, TAU);
  g.fill();

  if (key > 0.02) {
    const kg = g.createRadialGradient(12.5, 10 + sway, 0, 12.5, 10 + sway, 9 * key);
    kg.addColorStop(0, `rgba(242,196,90,${0.85 * key})`);
    kg.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = kg;
    g.fillRect(3.5, 1 + sway, 18, 18);
  }
  g.fillStyle = key > 0.5 ? "#F2C45A" : BRONZE_DARK;
  g.beginPath();
  g.arc(12.5, 10 + sway, 1.9, 0, TAU);
  g.fill();

  g.fillStyle = "#E9C7A2";
  g.beginPath();
  g.arc(0, -7.5, 5.6, 0, TAU);
  g.fill();
  g.fillStyle = "#2A2622";
  g.beginPath();
  g.arc(0, -8.2, 5.8, Math.PI * 1.02, Math.PI * 1.98);
  g.quadraticCurveTo(3, -10, -5.7, -8.4);
  g.fill();
  g.fillStyle = "rgba(200,100,60,.35)";
  g.beginPath();
  g.arc(2.8, -5.8, 1.2, 0, TAU);
  g.fill();

  g.fillStyle = "#B89B5E";
  g.fillRect(-0.9, -21, 1.8, 8);
  g.fillStyle = "#8C6A2E";
  g.fillRect(-1.1, -17.4, 2.2, 0.8);
  g.fillStyle = "rgba(201,164,92,.2)";
  g.beginPath();
  g.ellipse(0, -21.5, 15.5, 2.3, 0, 0, TAU);
  g.fill();
  const th = t * 24;
  const ex = 15 * Math.cos(th);
  g.strokeStyle = BRONZE;
  g.lineWidth = 1 + 1.9 * Math.abs(Math.sin(th));
  g.beginPath();
  g.moveTo(-ex, -21.5);
  g.lineTo(ex, -21.5);
  g.stroke();
  g.strokeStyle = "rgba(255,255,255,.55)";
  g.lineWidth = 0.6;
  g.beginPath();
  g.moveTo(-ex * 0.9, -22);
  g.lineTo(ex * 0.9, -22);
  g.stroke();
  g.fillStyle = BRONZE_DARK;
  g.beginPath();
  g.arc(0, -21.5, 1.6, 0, TAU);
  g.fill();
  g.restore();
}
