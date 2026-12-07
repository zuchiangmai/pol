export interface IslandSceneOptions {
  readonly cityDid: string;
  readonly cityName: string;
  readonly handle: string;
  readonly onAlidadeAngle?: ((deg: number) => void) | undefined;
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
  | { readonly kind: "pharos"; readonly x: number; readonly z: number }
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

interface Projected {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly s: number;
}

const TAU = Math.PI * 2;
const SEAT_ACCENTS = ["#2C7A8C", "#2A6F5B", "#B8893A", "#3F528C", "#AD543B"] as const;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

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

function seatStyleFor(handle: string): { readonly angle: number; readonly accent: string } {
  const clean = handle.trim().toLowerCase() || "guest";
  if (clean === "ray") return { angle: 0.62, accent: "#2C7A8C" };
  const h = hashString(clean);
  const unit = (h % 1000) / 1000;
  const side = h % 2 === 0 ? 1 : -1;
  const offset = 0.28 + unit * 0.62;
  const angle = Math.PI * 0.5 - side * offset;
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
    w: 23,
    d: 21,
    h: 19,
    accent: seatAccent,
  });

  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * TAU + 0.08;
    const diff = Math.abs(((a - seatAngle + Math.PI * 3) % TAU) - Math.PI);
    if (diff < 0.25) continue;
    if (Math.abs(Math.cos(a)) > 0.96 || Math.abs(Math.sin(a)) > 0.96) continue;
    out.push({
      kind: "hall",
      x: Math.cos(a) * 152,
      z: Math.sin(a) * 152,
      w: 15 + hashUnit(i * 3 + citySeed) * 4,
      d: 14 + hashUnit(i * 5 + citySeed) * 4,
      h: 12 + hashUnit(i * 7 + citySeed) * 6,
      roof: i % 3 === 0 ? "terracotta" : "limestone",
      cypress: i % 2 === 0,
    });
  }

  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * TAU;
    if (Math.sin(a) > 0.88 && Math.abs(Math.cos(a)) < 0.3) continue;
    out.push({
      kind: "hall",
      x: Math.cos(a) * 212,
      z: Math.sin(a) * 212,
      w: i === 6 ? 26 : 15 + hashUnit(i * 11 + citySeed) * 5,
      d: i === 6 ? 22 : 13 + hashUnit(i * 13 + citySeed) * 4,
      h: i === 6 ? 16 : 14 + hashUnit(i * 17 + citySeed) * 8,
      roof: i % 3 === 0 ? "terracotta" : "limestone",
      cypress: true,
    });
  }

  out.push({ kind: "pharos", x: 38, z: 278 });
  out.push({ kind: "pharos", x: -38, z: 278 });

  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * TAU;
    if (Math.sin(a) > 0.86) continue;
    out.push({
      kind: "hall",
      x: Math.cos(a) * 276,
      z: Math.sin(a) * 276,
      w: 13,
      d: 13,
      h: 11 + hashUnit(i * 23 + citySeed) * 7,
      roof: i % 4 === 0 ? "bronze" : "limestone",
      cypress: true,
    });
  }

  return out;
}

const DUST_MOTES: readonly DustMote[] = Array.from({ length: 30 }, (_, i) => ({
  ang: hashUnit(i * 7 + 1) * TAU,
  rad: 30 + hashUnit(i * 11 + 2) * 255,
  y: 12 + hashUnit(i * 13 + 3) * 90,
  sp: 0.12 + hashUnit(i * 17 + 4) * 0.24,
  sz: 1 + hashUnit(i * 19 + 5) * 1.7,
}));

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
  let flyStart: number | undefined;
  let flyDone: (() => void) | undefined;
  let lastReportedDeg = Number.NaN;

  const resize = (): void => {
    const rect = canvas.getBoundingClientRect();
    w = Math.max(1, Math.round(rect.width || window.innerWidth || 1280));
    h = Math.max(1, Math.round(rect.height || window.innerHeight || 840));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  };

  resize();

  const onPointerMove = (e: PointerEvent): void => {
    ptrX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    ptrY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
  };

  const renderFrame = (now: number): void => {
    if (dead) return;
    const t = reduced ? 1.5 : now * 0.001;
    curX += (ptrX - curX) * 0.06;
    curY += (ptrY - curY) * 0.06;

    const dark = readDark();
    const dt = flyStart === undefined ? 0 : clamp((now - flyStart) / 1080, 0, 1);
    const ease = dt * dt * (3 - 2 * dt);

    const mobile = w < 640;
    const basePitch = mobile ? 0.56 : 0.49;
    const yaw = curX * 0.1 * (1 - ease) + Math.sin(dt * Math.PI) * 0.14;
    const pitch = lerp(basePitch, 0.96, ease) + curY * 0.025 * (1 - ease);
    const camDist = lerp(1160, 92, ease);
    const targetX = lerp(0, gx, ease);
    const targetY = lerp(0, 16, ease);
    const targetZ = lerp(0, gz, ease);

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const baseFov = mobile ? Math.min(w * 1.74, h * 1.08) : Math.min(w * 0.92, h * 1.32);
    const fov = lerp(baseFov, Math.min(w, h) * 0.98, ease);
    const horizonY = h * lerp(mobile ? 0.115 : 0.125, 0.28, ease);
    const centerY = h * lerp(mobile ? 0.285 : 0.295, 0.5, ease);

    const project = (wx: number, wy: number, wz: number): Projected => {
      const dx = wx - targetX;
      const dy = wy - targetY;
      const dz = wz - targetZ;
      const rx = dx * cy - dz * sy;
      const rz = dx * sy + dz * cy;
      const ry = dy * cp - rz * sp;
      const cz = camDist - rz * cp - dy * sp;
      const s = fov / Math.max(32, cz);
      return { x: w * 0.5 + rx * s, y: centerY - ry * s, z: cz, s };
    };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const skyG = ctx.createLinearGradient(0, 0, 0, horizonY + 8);
    if (dark) {
      skyG.addColorStop(0, "#071018");
      skyG.addColorStop(0.6, "#122332");
      skyG.addColorStop(1, "#213847");
    } else {
      skyG.addColorStop(0, "#DED7C6");
      skyG.addColorStop(0.58, "#F0E9D9");
      skyG.addColorStop(1, "#F9EDD4");
    }
    ctx.fillStyle = skyG;
    ctx.fillRect(0, 0, w, horizonY + 4);

    const sunX = w * 0.5 - curX * 18;
    const sunY = horizonY * 0.42;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, w * 0.48);
    sunGlow.addColorStop(0, dark ? "rgba(214,168,86,0.28)" : "rgba(255,236,188,0.78)");
    sunGlow.addColorStop(0.5, dark ? "rgba(74,124,156,0.10)" : "rgba(235,196,122,0.22)");
    sunGlow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, w, horizonY + 36);

    ctx.beginPath();
    ctx.moveTo(0, horizonY + 2);
    for (let x = 0; x <= w; x += 20) {
      const nx = x / Math.max(1, w);
      const mh = (Math.sin(nx * 5.4 + 0.6) * 0.45 + Math.sin(nx * 14.2) * 0.18 + 0.56) * (1 - Math.abs(nx - 0.5) * 0.52);
      ctx.lineTo(x, horizonY - mh * (mobile ? 26 : 36) * (1 - ease * 0.7));
    }
    ctx.lineTo(w, horizonY + 2);
    ctx.closePath();
    ctx.fillStyle = dark ? "rgba(15, 30, 44, 0.76)" : "rgba(176, 190, 195, 0.52)";
    ctx.fill();

    const seaG = ctx.createLinearGradient(0, horizonY, 0, h);
    if (dark) {
      seaG.addColorStop(0, "#132938");
      seaG.addColorStop(0.42, "#0C1E2B");
      seaG.addColorStop(1, "#07121A");
    } else {
      seaG.addColorStop(0, "#B7CBD1");
      seaG.addColorStop(0.36, "#8DAAB5");
      seaG.addColorStop(0.72, "#7494A1");
      seaG.addColorStop(1, "#668694");
    }
    ctx.fillStyle = seaG;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    const astroCenterY = h * (mobile ? 0.715 : 0.72);
    if (ease < 0.7) {
      const lowerGlow = ctx.createRadialGradient(w * 0.5, astroCenterY, 18, w * 0.5, astroCenterY, mobile ? 230 : 290);
      lowerGlow.addColorStop(0, dark ? "rgba(214,168,86,0.16)" : "rgba(255,244,218,0.34)");
      lowerGlow.addColorStop(0.6, dark ? "rgba(214,168,86,0.05)" : "rgba(245,232,202,0.12)");
      lowerGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = lowerGlow;
      ctx.fillRect(0, horizonY, w, h - horizonY);
    }

    ctx.lineWidth = 1;
    for (let i = 0; i < 32; i++) {
      const f = (i + 0.5) / 32;
      const wy = horizonY + f ** 1.55 * (h - horizonY);
      const len = 18 + f * 92;
      const span = w + 220;
      const px = ((((hashUnit(i * 19) * span + t * (6 + f * 15) * (i % 2 ? 1 : -1)) % span) + span) % span) - 110;
      ctx.strokeStyle = dark ? `rgba(214,168,86,${0.05 + f * 0.07})` : `rgba(255,252,242,${0.15 + f * 0.18})`;
      ctx.beginPath();
      ctx.moveTo(px, wy);
      ctx.lineTo(px + len, wy);
      ctx.stroke();
    }

    const drawRing = (rOut: number, rIn: number, fill: string | null, stroke: string | null): void => {
      ctx.beginPath();
      for (let i = 0; i <= 68; i++) {
        const a = (i / 68) * TAU;
        const p = project(Math.cos(a) * rOut, 0, Math.sin(a) * rOut);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      if (rIn > 0) {
        for (let i = 68; i >= 0; i--) {
          const a = (i / 68) * TAU;
          const p = project(Math.cos(a) * rIn, 0, Math.sin(a) * rIn);
          ctx.lineTo(p.x, p.y);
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

    const travA = dark ? "#1B2C37" : "#EBE3D2";
    const travB = dark ? "#223643" : "#F5F0E4";
    const canal = dark ? "#0E2533" : "#759FAD";
    const rim = dark ? "rgba(214,168,86,0.28)" : "rgba(154,118,56,0.32)";

    drawRing(316, 0, dark ? "rgba(3,9,15,0.56)" : "rgba(42,70,82,0.26)", null);
    drawRing(304, 246, travA, rim);
    drawRing(246, 233, canal, null);
    drawRing(233, 182, travB, rim);
    drawRing(182, 171, canal, null);
    drawRing(171, 122, travA, rim);
    drawRing(122, 113, canal, null);
    drawRing(113, 72, travB, rim);
    drawRing(72, 0, dark ? "#273D4B" : "#FAF5E8", dark ? "rgba(229,193,123,0.52)" : "rgba(184,137,58,0.56)");

    ctx.strokeStyle = dark ? "rgba(229,193,123,0.24)" : "rgba(184,137,58,0.30)";
    ctx.lineWidth = 1.6;
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const p1 = project(Math.cos(a) * 26, 0.5, Math.sin(a) * 26);
      const p2 = project(Math.cos(a) * 302, 0.5, Math.sin(a) * 302);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    const pulse = (t * 0.38) % 1;
    drawRing(22 + pulse * 48, 20 + pulse * 48, null, `rgba(214,168,86,${(1 - pulse) * 0.42})`);

    const wLight = dark ? "#2E4453" : "#FBF7EE";
    const wShade = dark ? "#1A2A35" : "#D4CCBC";
    const roofCols: Record<RoofTone, string> = {
      limestone: dark ? "#3A5364" : "#EFE9DC",
      terracotta: dark ? "#9E4B33" : "#C66742",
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
      if (s < 0.36) return;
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

    let activeSeat = { x: w * 0.5, y: centerY, topY: centerY - 24 };
    const sorted = structures.map((item) => ({ item, p: project(item.x, 0, item.z) })).sort((a, b) => b.p.z - a.p.z);

    for (const { item, p } of sorted) {
      if (item.kind === "tholos") {
        drawRing(25, 0, dark ? "#334B5B" : "#EAE2D0", null);
        const cGround = project(0, 0, 0);
        const cBase = project(0, 14, 0);
        const cPeak = project(0, 27, 0);
        const rx = 18 * cBase.s;
        ctx.fillStyle = wLight;
        ctx.fillRect(cBase.x - rx * 0.85, cBase.y, rx * 1.7, cGround.y - cBase.y);
        ctx.beginPath();
        ctx.moveTo(cPeak.x, cPeak.y);
        ctx.lineTo(cBase.x + rx, cBase.y);
        ctx.lineTo(cBase.x - rx, cBase.y);
        ctx.closePath();
        ctx.fillStyle = dark ? "#A8563A" : "#C86843";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cPeak.x, cPeak.y, Math.max(2, 2.6 * cPeak.s), 0, TAU);
        ctx.fillStyle = "#E5C17B";
        ctx.fill();
      } else if (item.kind === "altar") {
        drawPrism(item.x, item.z, item.w, item.d, item.h, 0, wLight, wShade, "#D6A856");
        const litPower = 0.24 + 0.12 * Math.sin(t * 2.3 + item.idx);
        const ap = project(item.x, item.h, item.z);
        const atTop = project(item.x, item.h + 40, item.z);
        const aw = Math.max(2, 3.8 * ap.s);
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
      } else if (item.kind === "seatVilla") {
        drawPrism(item.x, item.z, item.w, item.d, item.h, 0, dark ? "#3B596C" : "#FFFDF9", wShade, "#235A48");
        const poolP = project(item.x, item.h + 0.4, item.z);
        const pr = Math.max(3.6, 7.6 * poolP.s);
        ctx.beginPath();
        ctx.ellipse(poolP.x, poolP.y, pr * 1.18, pr * 0.68, 0, 0, TAU);
        ctx.fillStyle = item.accent;
        ctx.fill();
        ctx.strokeStyle = "#F2D399";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        const topBeam = project(item.x, 165, item.z);
        const bw = Math.max(5.5, 11 * poolP.s);
        const bg = ctx.createLinearGradient(poolP.x, poolP.y, topBeam.x, topBeam.y);
        bg.addColorStop(0, "rgba(242, 208, 134, 0.78)");
        bg.addColorStop(0.5, "rgba(242, 208, 134, 0.22)");
        bg.addColorStop(1, "rgba(242, 208, 134, 0)");
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.moveTo(poolP.x - bw, poolP.y);
        ctx.lineTo(poolP.x + bw, poolP.y);
        ctx.lineTo(topBeam.x + bw * 2.1, topBeam.y);
        ctx.lineTo(topBeam.x - bw * 2.1, topBeam.y);
        ctx.closePath();
        ctx.fill();

        activeSeat = {
          x: poolP.x,
          y: poolP.y,
          topY: project(item.x, 42, item.z).y,
        };
      } else if (item.kind === "pharos") {
        drawPrism(item.x, item.z, 12, 12, 22, 0, wLight, wShade, roofCols.limestone);
        drawPrism(item.x, item.z, 7.5, 7.5, 16, 22, wLight, wShade, "#D6A856");
        const beacon = project(item.x, 40, item.z);
        ctx.beginPath();
        ctx.arc(beacon.x, beacon.y, Math.max(2.2, 3.2 * beacon.s), 0, TAU);
        ctx.fillStyle = "#FFE8A6";
        ctx.fill();
      } else {
        drawPrism(item.x, item.z, item.w, item.d, item.h, 0, wLight, wShade, roofCols[item.roof]);
        if (item.cypress) drawCypress(item.x + item.w * 0.56, item.z + item.d * 0.32, p.s);
      }
    }

    ctx.fillStyle = dark ? "rgba(242, 211, 153, 0.40)" : "rgba(184, 137, 58, 0.34)";
    for (const m of DUST_MOTES) {
      const my = (m.y + t * 6 * m.sp) % 105;
      const mp = project(Math.cos(m.ang + t * 0.05) * m.rad, my, Math.sin(m.ang + t * 0.05) * m.rad);
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, m.sz * clamp(mp.s, 0.45, 1.3), 0, TAU);
      ctx.fill();
    }

    if (ease < 0.62) {
      const alpha = clamp(1 - ease * 1.6, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;

      const southGate = project(0, 0, 304);
      const meridianG = ctx.createLinearGradient(w * 0.5, southGate.y, w * 0.5, astroCenterY);
      meridianG.addColorStop(0, dark ? "rgba(229,193,123,0.46)" : "rgba(255,238,196,0.62)");
      meridianG.addColorStop(1, "rgba(229,193,123,0)");
      ctx.strokeStyle = meridianG;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(w * 0.5, southGate.y);
      ctx.lineTo(w * 0.5, astroCenterY - 90);
      ctx.stroke();

      ctx.fillStyle = "#19473F";
      ctx.beginPath();
      ctx.arc(w * 0.5, southGate.y + 8, 3.6, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = "#FFE5A4";
      ctx.lineWidth = 1;
      ctx.stroke();

      const label = `@${options.handle}`;
      ctx.font = `600 12px ui-monospace, "SF Mono", Menlo, monospace`;
      const tw = ctx.measureText(label).width;
      const pw = tw + 26;
      const ph = 26;
      const px = clamp(activeSeat.x - pw / 2, 12, w - pw - 12);
      const py = clamp(activeSeat.topY - ph - 6, 12, h - ph - 12);

      ctx.strokeStyle = "rgba(229, 193, 123, 0.9)";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(px + pw / 2, py + ph);
      ctx.lineTo(activeSeat.x, activeSeat.y);
      ctx.stroke();

      ctx.fillStyle = dark ? "rgba(14, 24, 33, 0.94)" : "rgba(251, 248, 241, 0.96)";
      ctx.strokeStyle = "rgba(214, 168, 86, 0.85)";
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

      const deg = (Math.atan2(activeSeat.y - astroCenterY, activeSeat.x - w * 0.5) * 180) / Math.PI + 90;
      if (options.onAlidadeAngle && (!Number.isFinite(lastReportedDeg) || Math.abs(deg - lastReportedDeg) > 0.8)) {
        lastReportedDeg = deg;
        options.onAlidadeAngle(deg);
      }
    }

    if (dt > 0.45) {
      const p = clamp((dt - 0.45) / 0.55, 0, 1);
      const k = p * p * (3 - 2 * p);
      const maxR = Math.hypot(w, h) * 1.05;
      ctx.save();
      ctx.beginPath();
      ctx.arc(activeSeat.x, activeSeat.y, Math.max(2, maxR * k), 0, TAU);
      const irisG = ctx.createRadialGradient(activeSeat.x, activeSeat.y, 0, activeSeat.x, activeSeat.y, Math.max(12, maxR * k));
      irisG.addColorStop(0, dark ? "rgba(20, 30, 42, 0.98)" : "rgba(250, 246, 236, 0.98)");
      irisG.addColorStop(0.65, dark ? "rgba(14, 22, 32, 0.94)" : "rgba(244, 238, 224, 0.94)");
      irisG.addColorStop(1, dark ? "rgba(14, 22, 32, 0.88)" : "rgba(236, 230, 216, 0.88)");
      ctx.fillStyle = irisG;
      ctx.fill();
      ctx.restore();
    }

    if (flyStart !== undefined && dt >= 1 && flyDone) {
      const finish = flyDone;
      flyDone = undefined;
      finish();
      return;
    }

    if (!reduced || flyStart !== undefined) {
      raf = requestAnimationFrame(renderFrame);
    }
  };

  const onResize = (): void => {
    resize();
    if (reduced && flyStart === undefined) renderFrame(performance.now());
  };

  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(onResize);
  ro?.observe(canvas);
  const mo =
    typeof MutationObserver === "undefined" || typeof document === "undefined"
      ? undefined
      : new MutationObserver(() => {
          if (reduced && flyStart === undefined) renderFrame(performance.now());
        });
  if (typeof document !== "undefined") {
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  renderFrame(performance.now());

  return {
    flyToCourtyard(onDone) {
      if (dead || reduced) {
        onDone();
        return;
      }
      if (flyStart !== undefined) return;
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
      ro?.disconnect();
      mo?.disconnect();
    },
  };
}
