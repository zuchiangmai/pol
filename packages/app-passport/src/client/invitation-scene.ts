export interface IslandSceneOptions {
  readonly cityDid: string;
  readonly cityName: string;
  readonly handle: string;
  readonly onAlidadeAngle?: ((deg: number) => void) | undefined;
  readonly onRequestEnter?: (() => void) | undefined;
  readonly onPortalPoint?: ((xPct: number, yPct: number) => void) | undefined;
}

export interface IslandController {
  flyToCourtyard(onDone: () => void): void;
  destroy(): void;
}

type RoofTone = "limestone" | "terracotta" | "bronze";

type Structure =
  | { readonly kind: "tholos"; readonly x: number; readonly z: number }
  | {
      readonly kind: "altar";
      readonly idx: number;
      readonly x: number;
      readonly z: number;
      readonly w: number;
      readonly d: number;
      readonly h: number;
    }
  | { readonly kind: "theatre"; readonly x: number; readonly z: number }
  | { readonly kind: "pharos"; readonly x: number; readonly z: number }
  | {
      readonly kind: "neighborVilla";
      readonly x: number;
      readonly z: number;
      readonly w: number;
      readonly d: number;
      readonly h: number;
      readonly pool: string;
    }
  | {
      readonly kind: "seatVilla";
      readonly x: number;
      readonly z: number;
      readonly w: number;
      readonly d: number;
      readonly h: number;
      readonly accent: string;
    }
  | {
      readonly kind: "hall";
      readonly x: number;
      readonly z: number;
      readonly w: number;
      readonly d: number;
      readonly h: number;
      readonly roof: RoofTone;
      readonly cypress: boolean;
    };

interface DustMote {
  readonly ang: number;
  readonly rad: number;
  readonly y: number;
  readonly sp: number;
  readonly sz: number;
}

interface SkyCloud {
  x: number;
  readonly yFrac: number;
  readonly scale: number;
  readonly speed: number;
  readonly puffs: readonly (readonly [number, number, number])[];
}

interface SkyBird {
  x: number;
  readonly yFrac: number;
  readonly phase: number;
  readonly speed: number;
}

interface Projected {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly s: number;
}

const TAU = Math.PI * 2;
const SEAT_ACCENTS = ["#2C7A8C", "#2A6F5B", "#B8893A", "#3F528C", "#AD543B"] as const;
const NEIGHBOR_POOLS = ["#E23B24", "#B8893A", "#3F528C", "#2C7A8C"] as const;

const CLAY = "#C8643C";
const SEA = "#2E6FA6";
const BRONZE = "#C9A45C";
const BRONZE_DARK = "#8C6A2E";

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const easeInOut = (k: number): number => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

function hashUnit(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function angleDiff(a: number, b: number): number {
  return Math.abs(((a - b + Math.PI * 3) % TAU) - Math.PI);
}

function seatStyleFor(handle: string): { readonly angle: number; readonly accent: string } {
  const clean = handle.trim().toLowerCase() || "guest";
  if (clean === "ray") return { angle: 0.14, accent: "#2C7A8C" };
  if (clean === "tali") return { angle: Math.PI - 0.16, accent: "#3F528C" };
  if (clean === "ivan") return { angle: Math.PI + 0.18, accent: "#E23B24" };
  if (clean === "fatahi") return { angle: -0.18, accent: "#B8893A" };
  const h = hashString(clean);
  const unit = (h % 1000) / 1000;
  const rightSide = h % 2 === 0;
  const delta = -0.24 + unit * 0.44;
  const angle = rightSide ? delta : Math.PI - delta;
  const accent = SEAT_ACCENTS[h % SEAT_ACCENTS.length] ?? "#2C7A8C";
  return { angle, accent };
}

function readDark(): boolean {
  if (typeof document === "undefined") return false;
  const attr = document.documentElement.dataset.theme;
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

function buildPolisStructures(seatAngle: number, seatAccent: string, citySeed: number): readonly Structure[] {
  const out: Structure[] = [{ kind: "tholos", x: 0, z: 0 }];

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU - Math.PI / 2;
    out.push({
      kind: "altar",
      idx: i,
      x: Math.cos(a) * 52,
      z: Math.sin(a) * 52,
      w: 7.5,
      d: 7.5,
      h: 12 + (i % 2) * 2,
    });
  }

  for (let i = 0; i < 16; i++) {
    if (i % 4 === 0) continue;
    const a = (i / 16) * TAU;
    out.push({
      kind: "hall",
      x: Math.cos(a) * 96,
      z: Math.sin(a) * 96,
      w: 16,
      d: 10,
      h: 15,
      roof: i % 2 === 0 ? "terracotta" : "limestone",
      cypress: false,
    });
  }

  out.push({
    kind: "seatVilla",
    x: Math.cos(seatAngle) * 152,
    z: Math.sin(seatAngle) * 152,
    w: 24,
    d: 20,
    h: 16,
    accent: seatAccent,
  });

  const neighborAngles = [0.78, 1.38, 1.98, 2.52];
  const placedAngles: number[] = [seatAngle];
  neighborAngles.forEach((na, idx) => {
    if (angleDiff(na, seatAngle) < 0.34) return;
    placedAngles.push(na);
    out.push({
      kind: "neighborVilla",
      x: Math.cos(na) * 152,
      z: Math.sin(na) * 152,
      w: 20,
      d: 18,
      h: 14,
      pool: NEIGHBOR_POOLS[idx % NEIGHBOR_POOLS.length] ?? "#2C7A8C",
    });
  });

  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * TAU + 0.08;
    if (angleDiff(a, seatAngle) < (Math.sin(a) > Math.sin(seatAngle) ? 0.42 : 0.25)) continue;
    if (placedAngles.some((pa) => angleDiff(a, pa) < 0.25)) continue;
    if (Math.abs(Math.cos(a)) > 0.96 || Math.abs(Math.sin(a)) > 0.96) continue;
    out.push({
      kind: "hall",
      x: Math.cos(a) * 152,
      z: Math.sin(a) * 152,
      w: 15 + hashUnit(i * 3 + citySeed) * 4,
      d: 14 + hashUnit(i * 5 + citySeed) * 4,
      h: 12 + hashUnit(i * 7 + citySeed) * 5,
      roof: i % 3 === 0 ? "terracotta" : "limestone",
      cypress: i % 2 === 0,
    });
  }

  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * TAU;
    if (Math.sin(a) > 0.88 && Math.abs(Math.cos(a)) < 0.3) continue;
    if (angleDiff(a, seatAngle) < 0.22 && Math.sin(a) > Math.sin(seatAngle)) continue;
    if (i === 19) {
      out.push({ kind: "theatre", x: Math.cos(a) * 212, z: Math.sin(a) * 212 });
      continue;
    }
    out.push({
      kind: "hall",
      x: Math.cos(a) * 212,
      z: Math.sin(a) * 212,
      w: 15 + hashUnit(i * 11 + citySeed) * 5,
      d: 13 + hashUnit(i * 13 + citySeed) * 4,
      h: 13 + hashUnit(i * 17 + citySeed) * 8,
      roof: i % 3 === 0 ? "terracotta" : "limestone",
      cypress: true,
    });
  }

  out.push({ kind: "pharos", x: 38, z: 278 });
  out.push({ kind: "pharos", x: -38, z: 278 });

  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * TAU;
    if (Math.sin(a) > 0.86) continue;
    if (angleDiff(a, seatAngle) < 0.18 && Math.sin(a) > Math.sin(seatAngle)) continue;
    out.push({
      kind: "hall",
      x: Math.cos(a) * 276,
      z: Math.sin(a) * 276,
      w: 13,
      d: 13,
      h: 11 + hashUnit(i * 23 + citySeed) * 6,
      roof: i % 4 === 0 ? "bronze" : "limestone",
      cypress: true,
    });
  }

  return out;
}

const DUST_MOTES: readonly DustMote[] = Array.from({ length: 34 }, (_, i) => ({
  ang: hashUnit(i * 7 + 1) * TAU,
  rad: 28 + hashUnit(i * 11 + 2) * 258,
  y: 10 + hashUnit(i * 13 + 3) * 88,
  sp: 0.12 + hashUnit(i * 17 + 4) * 0.24,
  sz: 1 + hashUnit(i * 19 + 5) * 1.7,
}));

function buildClouds(seed: number): SkyCloud[] {
  return Array.from({ length: 7 }, (_, i) => {
    const puffCount = 4 + (i % 3);
    const puffs: [number, number, number][] = [];
    for (let j = 0; j < puffCount; j++) {
      puffs.push([
        (j - puffCount / 2) * 15 + hashUnit(i * 31 + j + seed) * 7,
        -hashUnit(i * 37 + j + seed) * 9,
        11 + hashUnit(i * 41 + j + seed) * 12,
      ]);
    }
    return {
      x: hashUnit(i * 13 + seed),
      yFrac: 0.1 + hashUnit(i * 17 + seed) * 0.78,
      scale: 0.75 + hashUnit(i * 23 + seed) * 0.65,
      speed: 4.5 + hashUnit(i * 29 + seed) * 6.5,
      puffs,
    };
  });
}

function buildBirds(seed: number): SkyBird[] {
  return Array.from({ length: 5 }, (_, i) => ({
    x: hashUnit(i * 47 + seed),
    yFrac: 0.16 + hashUnit(i * 53 + seed) * 0.62,
    phase: hashUnit(i * 59 + seed) * TAU,
    speed: 13 + hashUnit(i * 61 + seed) * 6,
  }));
}

function drawFlyer(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  t: number,
  tilt: number,
  keyGlow: number,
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
    g.lineWidth = 3.5;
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

  if (keyGlow > 0.02) {
    const kg = g.createRadialGradient(12.5, 10 + sway, 0, 12.5, 10 + sway, 10 * keyGlow);
    kg.addColorStop(0, `rgba(242,196,90,${0.9 * keyGlow})`);
    kg.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = kg;
    g.fillRect(2.5, sway, 20, 20);
  }
  g.fillStyle = "#F2C45A";
  g.beginPath();
  g.arc(12.5, 10 + sway, 2, 0, TAU);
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

  g.fillStyle = "#B89B5E";
  g.fillRect(-0.9, -21, 1.8, 8);
  g.fillStyle = "rgba(201,164,92,0.24)";
  g.beginPath();
  g.ellipse(0, -21.5, 15.5, 2.3, 0, 0, TAU);
  g.fill();
  const th = t * 24;
  const ex = 15 * Math.cos(th);
  g.strokeStyle = BRONZE;
  g.lineWidth = 1.1 + 1.8 * Math.abs(Math.sin(th));
  g.beginPath();
  g.moveTo(-ex, -21.5);
  g.lineTo(ex, -21.5);
  g.stroke();
  g.fillStyle = BRONZE_DARK;
  g.beginPath();
  g.arc(0, -21.5, 1.6, 0, TAU);
  g.fill();
  g.restore();
}

export function startIslandScene(canvas: HTMLCanvasElement, options: IslandSceneOptions): IslandController {
  const ctx = canvas.getContext("2d");
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!ctx) {
    return {
      flyToCourtyard(onDone) {
        onDone();
      },
      destroy() {},
    };
  }

  const citySeed = (hashString(options.cityDid || options.cityName || "zuzalu") % 997) / 997;
  const seat = seatStyleFor(options.handle);
  const structures = buildPolisStructures(seat.angle, seat.accent, citySeed);
  const clouds = buildClouds(citySeed);
  const birds = buildBirds(citySeed);
  const STARS: readonly (readonly [number, number, number, number])[] = Array.from({ length: 72 }, (_, i) => [
    hashUnit(i * 71 + 3),
    hashUnit(i * 73 + 5),
    0.6 + hashUnit(i * 79 + 7) * 1.3,
    hashUnit(i * 83 + 11) * TAU,
  ]);

  const gx = Math.cos(seat.angle) * 152;
  const gz = Math.sin(seat.angle) * 152;

  let w = 0;
  let h = 0;
  let dpr = 1;
  let ptrX = 0;
  let ptrY = 0;
  let curX = 0;
  let curY = 0;
  let raf = 0;
  let dead = false;
  let prevNow = performance.now();
  let flyStart: number | undefined;
  let flyDone: (() => void) | undefined;
  let portalTriggered = false;
  let lastReportedDeg = Number.NaN;
  let seatHit = { x: 0, y: 0, pillX: 0, pillY: 0, pillW: 0, pillH: 0, r: 36 };

  const resize = (): void => {
    const rect = canvas.getBoundingClientRect();
    w = Math.max(1, Math.round(rect.width || window.innerWidth || 1280));
    h = Math.max(1, Math.round(rect.height || window.innerHeight || 860));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    clouds.forEach((c, i) => {
      if (c.x <= 1) c.x = hashUnit(i * 13 + citySeed) * w;
    });
    birds.forEach((b, i) => {
      if (b.x <= 1) b.x = hashUnit(i * 47 + citySeed) * w;
    });
  };

  resize();

  const isInsideSeat = (clientX: number, clientY: number): boolean => {
    const rect = canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    if (Math.hypot(lx - seatHit.x, ly - seatHit.y) <= seatHit.r * 1.55) return true;
    return (
      lx >= seatHit.pillX - 6 &&
      lx <= seatHit.pillX + seatHit.pillW + 6 &&
      ly >= seatHit.pillY - 6 &&
      ly <= seatHit.pillY + seatHit.pillH + 6
    );
  };

  const onPointerMove = (e: PointerEvent): void => {
    ptrX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    ptrY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    if (flyStart === undefined && options.onRequestEnter) {
      canvas.style.cursor = isInsideSeat(e.clientX, e.clientY) ? "pointer" : "default";
    }
  };

  const onCanvasClick = (e: MouseEvent): void => {
    if (flyStart !== undefined || !options.onRequestEnter) return;
    if (isInsideSeat(e.clientX, e.clientY)) {
      options.onRequestEnter();
    }
  };

  const onWheel = (e: WheelEvent): void => {
    if (flyStart !== undefined || !options.onRequestEnter) return;
    if (Math.abs(e.deltaY) > 28) {
      options.onRequestEnter();
    }
  };

  const renderFrame = (now: number): void => {
    if (dead) return;
    const dtSec = clamp((now - prevNow) * 0.001, 0, 0.05);
    prevNow = now;
    const t = now * 0.001;
    const parallaxScale = reduced ? 0.35 : 1;
    curX += (ptrX * parallaxScale - curX) * 0.06;
    curY += (ptrY * parallaxScale - curY) * 0.06;

    const dark = readDark();
    const p = flyStart === undefined ? 0 : clamp((now - flyStart) / 1660, 0, 1);
    const ease = easeInOut(p);

    const mobile = w < 640;
    const astroCenterY = h * (mobile ? 0.525 : 0.52);

    const basePitch = mobile ? 0.45 : 0.4;
    const overheadBank = Math.sin(p * Math.PI) * 0.18;
    const pitch = lerp(basePitch, 0.27, ease) + overheadBank + curY * 0.022 * (1 - ease);
    const yawBank = Math.sin(p * Math.PI) * (gx >= 0 ? -0.22 : 0.22);
    const yaw = curX * 0.1 * (1 - ease) + yawBank;
    const baseCamDist = mobile ? 940 : 900;
    const endCamDist = mobile ? 72 : 64;
    const camDist = baseCamDist * (endCamDist / baseCamDist) ** ease;
    const targetX = lerp(0, gx, ease);
    const targetY = lerp(0, 9.5, ease);
    const targetZ = lerp(0, gz + 6, ease);

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const baseFov = mobile ? Math.min(w * 1.48, h * 0.72) : Math.min(w * 0.92, h * 1.32);
    const fov = lerp(baseFov, Math.min(w, h) * 1.06, ease);
    const horizonY = h * lerp(mobile ? 0.43 : 0.46, 0.76, ease);
    const centerY = h * lerp(mobile ? 0.22 : 0.215, 0.56, ease);

    const project = (wx: number, wy: number, wz: number): Projected => {
      const dx = wx - targetX;
      const dy = wy - targetY;
      const dz = wz - targetZ;
      const rx = dx * cy - dz * sy;
      const rz = dx * sy + dz * cy;
      const ry = dy * cp - rz * sp;
      const cz = camDist - rz * cp - dy * sp;
      const s = fov / Math.max(24, cz);
      return { x: w * 0.5 + rx * s, y: centerY - ry * s, z: cz, s };
    };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const seaG = ctx.createLinearGradient(0, 0, 0, horizonY + 8);
    if (dark) {
      seaG.addColorStop(0, "#071118");
      seaG.addColorStop(0.55, "#0C1D29");
      seaG.addColorStop(1, "#152C3C");
    } else {
      seaG.addColorStop(0, "#6E8E9C");
      seaG.addColorStop(0.52, "#8EAAB5");
      seaG.addColorStop(1, "#B8CDD3");
    }
    ctx.fillStyle = seaG;
    ctx.fillRect(0, 0, w, horizonY + 4);

    ctx.lineWidth = 1;
    for (let i = 0; i < 26; i++) {
      const f = (i + 0.5) / 26;
      const wy = f ** 1.35 * (horizonY - 8);
      const len = 18 + (1 - f) * 76;
      const span = w + 220;
      const px = ((((hashUnit(i * 19) * span + t * (6 + (1 - f) * 14) * (i % 2 ? 1 : -1)) % span) + span) % span) - 110;
      ctx.strokeStyle = dark ? `rgba(214,168,86,${0.05 + f * 0.08})` : `rgba(255,252,244,${0.18 + f * 0.22})`;
      ctx.beginPath();
      ctx.moveTo(px, wy);
      ctx.lineTo(px + len, wy);
      ctx.stroke();
    }

    const skyG = ctx.createLinearGradient(0, horizonY, 0, h);
    if (dark) {
      skyG.addColorStop(0, "#213847");
      skyG.addColorStop(0.46, "#122332");
      skyG.addColorStop(1, "#071018");
    } else {
      skyG.addColorStop(0, "#F9EDD2");
      skyG.addColorStop(0.44, "#F2EBDC");
      skyG.addColorStop(1, "#E5DED0");
    }
    ctx.fillStyle = skyG;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    for (let x = 0; x <= w; x += 20) {
      const nx = x / Math.max(1, w);
      const mh = (Math.sin(nx * 5.4 + 0.6) * 0.45 + Math.sin(nx * 14.2) * 0.18 + 0.56) * (1 - Math.abs(nx - 0.5) * 0.48);
      ctx.lineTo(x, horizonY + mh * (mobile ? 24 : 34) * (1 - ease * 0.65));
    }
    ctx.lineTo(w, horizonY);
    ctx.closePath();
    ctx.fillStyle = dark ? "rgba(15, 30, 44, 0.72)" : "rgba(176, 190, 195, 0.46)";
    ctx.fill();

    const sunX = (dark ? w * 0.2 : w * 0.8) - curX * 14;
    const sunY = lerp(horizonY, h, 0.34);
    const sunR = mobile ? 15 : 22;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, sunR * 0.4, sunX, sunY, w * 0.42);
    sunGlow.addColorStop(0, dark ? "rgba(214,168,86,0.24)" : "rgba(255,238,192,0.74)");
    sunGlow.addColorStop(0.5, dark ? "rgba(74,124,156,0.08)" : "rgba(235,196,122,0.20)");
    sunGlow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, Math.max(0, horizonY - 40), w, h - Math.max(0, horizonY - 40));

    if (ease < 0.85) {
      ctx.save();
      ctx.globalAlpha = clamp(1 - ease * 1.15, 0, 1);
      ctx.fillStyle = dark ? "#E8EEF7" : "#FFF7DF";
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR, 0, TAU);
      ctx.fill();
      if (dark) {
        ctx.fillStyle = "#122332";
        ctx.beginPath();
        ctx.arc(sunX + sunR * 0.44, sunY - sunR * 0.2, sunR * 0.88, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    if (dark) {
      for (const [sx, sy, ss, ph] of STARS) {
        const py = horizonY + 18 + sy * Math.max(10, h - horizonY - 24);
        ctx.globalAlpha = (0.3 + 0.65 * Math.abs(Math.sin(t * 0.9 + ph))) * (1 - ease * 0.6);
        ctx.fillStyle = "#DDE7F3";
        ctx.fillRect(sx * w, py, ss, ss);
      }
      ctx.globalAlpha = 1;
    }

    const skySpan = Math.max(80, h - horizonY);
    for (const c of clouds) {
      c.x += c.speed * dtSec;
      if (c.x - 100 * c.scale > w) c.x = -100 * c.scale;
      const cySky = horizonY + 34 + c.yFrac * (skySpan - 64);
      ctx.globalAlpha = (dark ? 0.34 : 0.72) * (1 - ease * 0.75);
      ctx.fillStyle = dark ? "#1C2E40" : "#FFFFFF";
      ctx.beginPath();
      for (const [dx, dy, rr] of c.puffs) {
        ctx.moveTo(c.x + (dx + rr) * c.scale, cySky + dy * c.scale);
        ctx.arc(c.x + dx * c.scale, cySky + dy * c.scale, rr * c.scale, 0, TAU);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (!dark && ease < 0.8) {
      ctx.strokeStyle = "rgba(22, 32, 42, 0.38)";
      ctx.lineWidth = 1.2;
      for (const b of birds) {
        b.x += b.speed * dtSec;
        if (b.x > w + 32) b.x = -32;
        const by = horizonY + 42 + b.yFrac * (skySpan - 80) + Math.sin(t * 0.8 + b.phase) * 5;
        const flap = Math.sin(t * 7 + b.phase) * 3;
        ctx.beginPath();
        ctx.moveTo(b.x - 5, by - flap);
        ctx.lineTo(b.x, by);
        ctx.lineTo(b.x + 5, by - flap);
        ctx.stroke();
      }
    }

    const drawRing = (rOut: number, rIn: number, fill: string | null, stroke: string | null): void => {
      ctx.beginPath();
      for (let i = 0; i <= 68; i++) {
        const a = (i / 68) * TAU;
        const pt = project(Math.cos(a) * rOut, 0, Math.sin(a) * rOut);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      if (rIn > 0) {
        for (let i = 68; i >= 0; i--) {
          const a = (i / 68) * TAU;
          const pt = project(Math.cos(a) * rIn, 0, Math.sin(a) * rIn);
          ctx.lineTo(pt.x, pt.y);
        }
      }
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    };

    const travA = dark ? "#1C2E3A" : "#EBE3D2";
    const travB = dark ? "#243947" : "#F5F0E4";
    const canal = dark ? "#0E2635" : "#759FAD";
    const rim = dark ? "rgba(214,168,86,0.30)" : "rgba(154,118,56,0.32)";

    drawRing(316, 0, dark ? "rgba(3,9,15,0.58)" : "rgba(42,70,82,0.26)", null);
    drawRing(304, 246, travA, rim);
    drawRing(246, 233, canal, null);
    drawRing(233, 182, travB, rim);
    drawRing(182, 171, canal, null);
    drawRing(171, 122, travA, rim);
    drawRing(122, 113, canal, null);
    drawRing(113, 72, travB, rim);
    drawRing(72, 0, dark ? "#29404F" : "#FAF5E8", dark ? "rgba(229,193,123,0.52)" : "rgba(184,137,58,0.56)");

    ctx.strokeStyle = dark ? "rgba(229,193,123,0.24)" : "rgba(184,137,58,0.30)";
    ctx.lineWidth = 1.65;
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const p1 = project(Math.cos(a) * 26, 0.4, Math.sin(a) * 26);
      const p2 = project(Math.cos(a) * 302, 0.4, Math.sin(a) * 302);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    const ringRadii = [117.5, 176.5, 239.5, 274] as const;
    for (let i = 0; i < 20; i++) {
      const rr = ringRadii[i % 4] ?? 176.5;
      const dir = i % 2 ? 1 : -1;
      const a0 = i * 2.39996 + t * dir * (0.1 + 0.03 * (i % 3));
      const qp = project(Math.cos(a0) * rr, 0.8, Math.sin(a0) * rr);
      ctx.fillStyle = i % 3 === 0 ? "#F2C45A" : dark ? "#9CC3E6" : "#2E6FA6";
      ctx.globalAlpha = dark ? 0.82 : 0.62;
      ctx.beginPath();
      ctx.arc(qp.x, qp.y, Math.max(1.2, 1.5 * qp.s), 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const pulse = (t * 0.36) % 1;
    drawRing(22 + pulse * 48, 20 + pulse * 48, null, `rgba(214,168,86,${(1 - pulse) * 0.42})`);

    const wLight = dark ? "#304757" : "#FBF7EE";
    const wShade = dark ? "#1B2C37" : "#D4CCBC";
    const roofCols: Record<RoofTone, string> = {
      limestone: dark ? "#3C5566" : "#EFE9DC",
      terracotta: dark ? "#A24E35" : "#C66742",
      bronze: "#B8893A",
    };

    const drawPrism = (
      cx: number,
      cz: number,
      bw: number,
      bd: number,
      bh: number,
      yBase: number,
      fLight: string,
      fShade: string,
      topCol: string,
    ): void => {
      const hw = bw * 0.5;
      const hd = bd * 0.5;
      const b0 = project(cx - hw, yBase, cz - hd);
      const b1 = project(cx + hw, yBase, cz - hd);
      const b2 = project(cx + hw, yBase, cz + hd);
      const b3 = project(cx - hw, yBase, cz + hd);
      const t0 = project(cx - hw, yBase + bh, cz - hd);
      const t1 = project(cx + hw, yBase + bh, cz - hd);
      const t2 = project(cx + hw, yBase + bh, cz + hd);
      const t3 = project(cx - hw, yBase + bh, cz + hd);

      ctx.beginPath();
      ctx.moveTo(b3.x, b3.y);
      ctx.lineTo(b2.x, b2.y);
      ctx.lineTo(t2.x, t2.y);
      ctx.lineTo(t3.x, t3.y);
      ctx.closePath();
      ctx.fillStyle = fLight;
      ctx.fill();

      ctx.beginPath();
      if (b1.x > b2.x) {
        ctx.moveTo(b2.x, b2.y);
        ctx.lineTo(b1.x, b1.y);
        ctx.lineTo(t1.x, t1.y);
        ctx.lineTo(t2.x, t2.y);
      } else {
        ctx.moveTo(b0.x, b0.y);
        ctx.lineTo(b3.x, b3.y);
        ctx.lineTo(t3.x, t3.y);
        ctx.lineTo(t0.x, t0.y);
      }
      ctx.closePath();
      ctx.fillStyle = fShade;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(t0.x, t0.y);
      ctx.lineTo(t1.x, t1.y);
      ctx.lineTo(t2.x, t2.y);
      ctx.lineTo(t3.x, t3.y);
      ctx.closePath();
      ctx.fillStyle = topCol;
      ctx.fill();
    };

    const drawCypress = (tx: number, tz: number, s: number): void => {
      if (s < 0.34) return;
      const base = project(tx, 0, tz);
      const tip = project(tx, 13, tz);
      const rad = Math.max(1.6, 2.8 * base.s);
      ctx.fillStyle = dark ? "#3F5E3B" : "#587236";
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(base.x + rad, base.y);
      ctx.lineTo(base.x - rad, base.y);
      ctx.closePath();
      ctx.fill();
    };

    const sorted = structures.map((item) => ({ item, p: project(item.x, 0, item.z) })).sort((a, b) => b.p.z - a.p.z);

    let doorwayScreen = project(gx, 6, gz + 9);
    let roofPeakScreen = project(gx, 26, gz);

    for (const { item, p: spPt } of sorted) {
      if (item.kind === "tholos") {
        drawRing(25, 0, dark ? "#334B5B" : "#EAE2D0", null);
        const cBase = project(0, 14, 0);
        const cFloor = project(0, 0, 0);
        const cPeak = project(0, 27, 0);
        const rx = 18 * cBase.s;
        ctx.fillStyle = wLight;
        ctx.fillRect(cBase.x - rx * 0.85, cBase.y, rx * 1.7, cFloor.y - cBase.y);
        ctx.beginPath();
        ctx.moveTo(cPeak.x, cPeak.y);
        ctx.lineTo(cBase.x + rx, cBase.y);
        ctx.lineTo(cBase.x - rx, cBase.y);
        ctx.closePath();
        ctx.fillStyle = dark ? "#A8563A" : "#C86843";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cPeak.x, cPeak.y, Math.max(1.8, 2.5 * cPeak.s), 0, TAU);
        ctx.fillStyle = "#E5C17B";
        ctx.fill();
      } else if (item.kind === "altar") {
        drawPrism(item.x, item.z, item.w, item.d, item.h, 0, wLight, wShade, "#D6A856");
        const litPower = 0.24 + 0.12 * Math.sin(t * 2.3 + item.idx);
        const ap = project(item.x, item.h, item.z);
        const atTop = project(item.x, item.h + 44, item.z);
        const aw = Math.max(1.8, 3.8 * ap.s);
        const ag = ctx.createLinearGradient(ap.x, ap.y, atTop.x, atTop.y);
        ag.addColorStop(0, `rgba(242, 204, 124, ${litPower})`);
        ag.addColorStop(1, "rgba(242, 204, 124, 0)");
        ctx.fillStyle = ag;
        ctx.beginPath();
        ctx.moveTo(ap.x - aw, ap.y);
        ctx.lineTo(ap.x + aw, ap.y);
        ctx.lineTo(atTop.x + aw * 1.5, atTop.y);
        ctx.lineTo(atTop.x - aw * 1.5, atTop.y);
        ctx.closePath();
        ctx.fill();
      } else if (item.kind === "theatre") {
        const tp = project(item.x, 1, item.z);
        ctx.strokeStyle = dark ? "#8C3B4D" : "#6E2838";
        ctx.lineWidth = Math.max(1.5, 2.4 * tp.s);
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          ctx.ellipse(tp.x, tp.y, (8 + k * 4.5) * tp.s, (4 + k * 2.4) * tp.s, 0, Math.PI, TAU);
          ctx.stroke();
        }
      } else if (item.kind === "neighborVilla") {
        drawPrism(item.x, item.z, item.w, item.d, item.h, 0, wLight, wShade, roofCols.limestone);
        const poolP = project(item.x, item.h + 0.4, item.z);
        const pr = Math.max(3, 5.2 * poolP.s);
        ctx.beginPath();
        ctx.ellipse(poolP.x, poolP.y, pr * 1.15, pr * 0.68, 0, 0, TAU);
        ctx.fillStyle = item.pool;
        ctx.fill();
      } else if (item.kind === "seatVilla") {
        const groundCenter = project(item.x, 0.5, item.z + 2);
        const haloR = Math.max(24, 34 * groundCenter.s) * (1 + 0.12 * Math.sin(t * 2.4));
        const haloG = ctx.createRadialGradient(groundCenter.x, groundCenter.y, 2, groundCenter.x, groundCenter.y, haloR);
        haloG.addColorStop(0, "rgba(242, 198, 96, 0.66)");
        haloG.addColorStop(1, "rgba(242, 198, 96, 0)");
        ctx.fillStyle = haloG;
        ctx.beginPath();
        ctx.arc(groundCenter.x, groundCenter.y, haloR, 0, TAU);
        ctx.fill();

        drawPrism(item.x, item.z + 2, item.w + 5, item.d + 9, 2.2, 0, dark ? "#3D586A" : "#F5EFE1", wShade, dark ? "#354E5E" : "#FAF5E8");

        const poolP = project(item.x, 2.5, item.z + 11);
        const pr = Math.max(3.5, 6.2 * poolP.s);
        ctx.beginPath();
        ctx.ellipse(poolP.x, poolP.y, pr * 1.35, pr * 0.66, 0, 0, TAU);
        ctx.fillStyle = item.accent;
        ctx.fill();
        ctx.strokeStyle = "#F2D399";
        ctx.lineWidth = Math.max(1, 1.3 * poolP.s);
        ctx.stroke();

        const hw = item.w * 0.5;
        const hd = item.d * 0.44;
        const wallBase = 2.2;
        const wallTop = wallBase + item.h;
        drawPrism(item.x, item.z - 1, item.w, item.d * 0.88, item.h, wallBase, dark ? "#3E5D70" : "#FFFDF8", wShade, "#235A48");

        for (let ci = 0; ci < 4; ci++) {
          const colX = item.x - hw * 0.75 + (ci / 3) * (hw * 1.5);
          const cb = project(colX, wallBase, item.z - 1 + hd + 0.5);
          const ct = project(colX, wallTop, item.z - 1 + hd + 0.5);
          ctx.strokeStyle = dark ? "#DCE7EF" : "#F5F0E4";
          ctx.lineWidth = Math.max(1.2, 2.1 * cb.s);
          ctx.beginPath();
          ctx.moveTo(cb.x, cb.y);
          ctx.lineTo(ct.x, ct.y);
          ctx.stroke();
        }

        const doorW = 3.2;
        const doorTop = wallBase + item.h * 0.68;
        const d0 = project(item.x - doorW, wallBase, item.z - 1 + hd + 0.7);
        const d1 = project(item.x + doorW, wallBase, item.z - 1 + hd + 0.7);
        const d2 = project(item.x + doorW, doorTop, item.z - 1 + hd + 0.7);
        const d3 = project(item.x - doorW, doorTop, item.z - 1 + hd + 0.7);
        ctx.beginPath();
        ctx.moveTo(d0.x, d0.y);
        ctx.lineTo(d1.x, d1.y);
        ctx.lineTo(d2.x, d2.y);
        ctx.lineTo(d3.x, d3.y);
        ctx.closePath();
        ctx.fillStyle = "#F2C45A";
        ctx.fill();

        const ridgeY = wallTop + 8.5;
        const eaveFL = project(item.x - hw - 1.4, wallTop, item.z - 1 + hd + 1.2);
        const eaveFR = project(item.x + hw + 1.4, wallTop, item.z - 1 + hd + 1.2);
        const eaveBL = project(item.x - hw - 1.4, wallTop, item.z - 1 - hd - 1.2);
        const eaveBR = project(item.x + hw + 1.4, wallTop, item.z - 1 - hd - 1.2);
        const ridgeF = project(item.x, ridgeY, item.z - 1 + hd + 1.2);
        const ridgeB = project(item.x, ridgeY, item.z - 1 - hd - 1.2);

        ctx.beginPath();
        if (eaveBR.x > eaveFR.x) {
          ctx.moveTo(ridgeF.x, ridgeF.y);
          ctx.lineTo(ridgeB.x, ridgeB.y);
          ctx.lineTo(eaveBR.x, eaveBR.y);
          ctx.lineTo(eaveFR.x, eaveFR.y);
        } else {
          ctx.moveTo(ridgeF.x, ridgeF.y);
          ctx.lineTo(ridgeB.x, ridgeB.y);
          ctx.lineTo(eaveBL.x, eaveBL.y);
          ctx.lineTo(eaveFL.x, eaveFL.y);
        }
        ctx.closePath();
        ctx.fillStyle = "#235A48";
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(ridgeF.x, ridgeF.y);
        ctx.lineTo(eaveFR.x, eaveFR.y);
        ctx.lineTo(eaveFL.x, eaveFL.y);
        ctx.closePath();
        ctx.fillStyle = "#19473F";
        ctx.fill();
        ctx.strokeStyle = "rgba(242, 211, 153, 0.55)";
        ctx.lineWidth = Math.max(0.9, 1.1 * ridgeF.s);
        ctx.stroke();

        ctx.fillStyle = "#E5C17B";
        ctx.beginPath();
        ctx.arc(ridgeF.x, ridgeF.y, clamp(2.1 * ridgeF.s, 1.6, 5.2), 0, TAU);
        ctx.fill();

        const shaftAlpha = clamp(1 - ease * 1.45, 0, 1);
        if (shaftAlpha > 0.01) {
          const beamBase = project(item.x, ridgeY, item.z - 1);
          const beamTop = project(item.x, ridgeY + 135, item.z - 1);
          const bw = Math.max(5, 10 * beamBase.s);
          const bg = ctx.createLinearGradient(beamBase.x, beamBase.y, beamTop.x, beamTop.y);
          bg.addColorStop(0, `rgba(242, 208, 134, ${0.64 * shaftAlpha})`);
          bg.addColorStop(0.5, `rgba(242, 208, 134, ${0.2 * shaftAlpha})`);
          bg.addColorStop(1, "rgba(242, 208, 134, 0)");
          ctx.fillStyle = bg;
          ctx.beginPath();
          ctx.moveTo(beamBase.x - bw, beamBase.y);
          ctx.lineTo(beamBase.x + bw, beamBase.y);
          ctx.lineTo(beamTop.x + bw * 2, beamTop.y);
          ctx.lineTo(beamTop.x - bw * 2, beamTop.y);
          ctx.closePath();
          ctx.fill();
        }

        doorwayScreen = project(item.x, wallBase + item.h * 0.36, item.z - 1 + hd + 1);
        roofPeakScreen = ridgeF;
        drawCypress(item.x + hw + 4.5, item.z - 2, spPt.s);
      } else if (item.kind === "pharos") {
        drawPrism(item.x, item.z, 12, 12, 22, 0, wLight, wShade, roofCols.limestone);
        drawPrism(item.x, item.z, 7.5, 7.5, 16, 22, wLight, wShade, "#D6A856");
        const beacon = project(item.x, 40, item.z);
        ctx.beginPath();
        ctx.arc(beacon.x, beacon.y, Math.max(2, 3 * beacon.s), 0, TAU);
        ctx.fillStyle = "#FFE8A6";
        ctx.fill();
      } else {
        drawPrism(item.x, item.z, item.w, item.d, item.h, 0, wLight, wShade, roofCols[item.roof]);
        if (item.cypress) drawCypress(item.x + item.w * 0.56, item.z + item.d * 0.32, spPt.s);
      }
    }

    ctx.fillStyle = dark ? "rgba(242, 211, 153, 0.42)" : "rgba(184, 137, 58, 0.34)";
    for (const m of DUST_MOTES) {
      const my = (m.y + t * 6 * m.sp) % 105;
      const mp = project(Math.cos(m.ang + t * 0.05) * m.rad, my, Math.sin(m.ang + t * 0.05) * m.rad);
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, m.sz * clamp(mp.s, 0.45, 1.3), 0, TAU);
      ctx.fill();
    }

    if (ease < 0.58) {
      const alpha = clamp(1 - ease * 1.75, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;

      const sightG = ctx.createLinearGradient(w * 0.5, astroCenterY, doorwayScreen.x, doorwayScreen.y);
      sightG.addColorStop(0, "rgba(214, 168, 86, 0)");
      sightG.addColorStop(0.42, dark ? "rgba(229, 193, 123, 0.34)" : "rgba(184, 137, 58, 0.30)");
      sightG.addColorStop(1, dark ? "rgba(242, 211, 153, 0.62)" : "rgba(184, 137, 58, 0.56)");
      ctx.strokeStyle = sightG;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(w * 0.5, astroCenterY);
      ctx.lineTo(doorwayScreen.x, doorwayScreen.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const label = `@${options.handle}`;
      ctx.font = `600 12px ui-monospace, "SF Mono", Menlo, monospace`;
      const tw = ctx.measureText(label).width;
      const pw = tw + 26;
      const ph = 26;
      const px = clamp(roofPeakScreen.x - pw / 2, 12, w - pw - 12);
      const py = clamp(roofPeakScreen.y - ph - 18, 12, h - ph - 12);

      ctx.strokeStyle = "rgba(229, 193, 123, 0.9)";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(px + pw / 2, py + ph);
      ctx.lineTo(roofPeakScreen.x, roofPeakScreen.y - 2);
      ctx.stroke();

      ctx.fillStyle = dark ? "rgba(14, 24, 33, 0.94)" : "rgba(251, 248, 241, 0.96)";
      ctx.strokeStyle = "rgba(214, 168, 86, 0.86)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 13);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = seat.accent;
      ctx.beginPath();
      ctx.arc(px + 11.5, py + ph / 2, 3.5, 0, TAU);
      ctx.fill();

      ctx.fillStyle = dark ? "#F5F2EA" : "#162026";
      ctx.textBaseline = "middle";
      ctx.fillText(label, px + 20, py + ph / 2 + 0.5);
      ctx.restore();

      seatHit = {
        x: doorwayScreen.x,
        y: doorwayScreen.y,
        pillX: px,
        pillY: py,
        pillW: pw,
        pillH: ph,
        r: Math.max(30, 26 * doorwayScreen.s),
      };

      const deg = (Math.atan2(doorwayScreen.y - astroCenterY, doorwayScreen.x - w * 0.5) * 180) / Math.PI + 90;
      if (options.onAlidadeAngle && (!Number.isFinite(lastReportedDeg) || Math.abs(deg - lastReportedDeg) > 0.7)) {
        lastReportedDeg = deg;
        options.onAlidadeAngle(deg);
      }
    }

    const hoverSide = gx >= 0 ? 1 : -1;
    const hoverX = w * 0.5 + hoverSide * Math.min(w * 0.3, 250) + Math.cos(t * 0.55) * 24;
    const hoverY = Math.min(h - 62, astroCenterY + (mobile ? 182 : 196)) + Math.sin(t * 1.1) * 8;

    if (flyStart === undefined) {
      drawFlyer(ctx, hoverX, hoverY, mobile ? 0.92 : 1.08, t, Math.sin(t * 0.65) * 0.08 - hoverSide * 0.06, 0.9, 0.85);
    } else {
      const startX = w * 0.5;
      const startY = astroCenterY - 12;
      const endX = doorwayScreen.x;
      const endY = doorwayScreen.y - 6;
      const ctrlX = lerp(startX, endX, 0.46) + hoverSide * (mobile ? 64 : 128);
      const ctrlY = Math.min(startY, roofPeakScreen.y) - h * (mobile ? 0.14 : 0.17);
      const inv = 1 - ease;
      const fx = inv * inv * startX + 2 * inv * ease * ctrlX + ease * ease * endX;
      const fy = inv * inv * startY + 2 * inv * ease * ctrlY + ease * ease * endY;
      const fs = lerp(mobile ? 1.05 : 1.22, mobile ? 2.05 : 2.55, ease);
      const vx = 2 * inv * (ctrlX - startX) + 2 * ease * (endX - ctrlX);
      const tilt = clamp(vx / 1400, -0.24, 0.24) * (1 - ease * 0.72);

      if (p < 0.88) {
        ctx.save();
        ctx.strokeStyle = dark ? "rgba(242, 211, 153, 0.28)" : "rgba(255, 255, 255, 0.62)";
        ctx.lineWidth = 1.2;
        for (let si = -1; si <= 1; si += 2) {
          ctx.beginPath();
          ctx.moveTo(fx + si * 15 * fs, fy + 10 * fs);
          ctx.lineTo(fx + si * 18 * fs, fy + 28 * fs);
          ctx.stroke();
        }
        ctx.restore();
      }

      drawFlyer(ctx, fx, fy, fs, t, tilt, 1, 1.05 - 0.35 * ease);

      const xPct = clamp((doorwayScreen.x / Math.max(1, w)) * 100, 5, 95);
      const yPct = clamp((doorwayScreen.y / Math.max(1, h)) * 100, 5, 95);
      if (p >= 0.85 && !portalTriggered) {
        portalTriggered = true;
        options.onPortalPoint?.(xPct, yPct);
      }
    }

    if (flyStart !== undefined && p >= 1 && flyDone) {
      const finish = flyDone;
      flyDone = undefined;
      finish();
      return;
    }

    raf = requestAnimationFrame(renderFrame);
  };

  const onResize = (): void => {
    resize();
  };

  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("wheel", onWheel, { passive: true });
  canvas.addEventListener("click", onCanvasClick);
  const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(onResize);
  ro?.observe(canvas);

  renderFrame(performance.now());

  return {
    flyToCourtyard(onDone) {
      if (dead) {
        onDone();
        return;
      }
      if (flyStart !== undefined) return;
      portalTriggered = false;
      canvas.style.cursor = "default";
      flyDone = onDone;
      flyStart = performance.now();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(renderFrame);
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("click", onCanvasClick);
      ro?.disconnect();
    },
  };
}
