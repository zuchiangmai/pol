import {
  BRONZE,
  buildScene,
  CLAY,
  clamp,
  DAY,
  drawAltars,
  drawBirds,
  drawBuilding,
  drawClouds,
  drawFlyer,
  drawSeaAndIsland,
  drawSky,
  drawTraffic,
  ease,
  groundPoint,
  lerp,
  NIGHT,
  type Scene,
  seedOf,
  TAU,
} from "@pol/landing";

export interface IslandSceneOptions {
  readonly cityDid: string;
  readonly cityName: string;
  readonly handle: string;
}

export interface IslandController {
  flyToCourtyard(onDone: () => void): void;
  destroy(): void;
}

function readDark(): boolean {
  if (typeof document === "undefined") return false;
  const attr = document.documentElement.dataset.theme;
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

function courtyardAngle(handle: string): number {
  const raw = ((seedOf(handle || "zuzalu") >>> 0) % 1000) / 1000;
  return -0.78 * Math.PI + raw * 0.56 * Math.PI;
}

export function startIslandScene(canvas: HTMLCanvasElement, options: IslandSceneOptions): IslandController {
  const g = canvas.getContext("2d");
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!g) {
    return {
      flyToCourtyard(onDone) {
        onDone();
      },
      destroy() {},
    };
  }

  const citySeed = seedOf(options.cityDid || options.cityName || "zuzalu");
  const angle = courtyardAngle(options.handle);
  const altars = Array.from({ length: 12 }, (_, i) => (i % 3 === 0 ? 1 : 0));

  let width = 0;
  let height = 0;
  let dpr = 1;
  let scene: Scene | undefined;
  let raf = 0;
  let dead = false;
  let prev = performance.now();
  let flyStart: number | undefined;
  let flyDone: (() => void) | undefined;

  const rebuild = (): void => {
    const rect = canvas.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width || window.innerWidth || 1280));
    const nextH = Math.max(1, Math.round(rect.height || window.innerHeight || 800));
    const nextDpr = Math.min(2, window.devicePixelRatio || 1);
    if (nextW === width && nextH === height && nextDpr === dpr && scene) return;
    width = nextW;
    height = nextH;
    dpr = nextDpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    scene = buildScene(width, height, {
      seed: citySeed,
      grow: 0.86,
      name: options.cityName || "Zuzalu",
      device: false,
    });
  };

  rebuild();

  const drawCourtyardBeacon = (sc: Scene, dark: boolean, t: number, focus: number): { readonly x: number; readonly y: number } => {
    const pt = groundPoint(sc, sc.R * 0.6, angle);
    const u = Math.max(1, sc.unit);
    const pulse = 1 + 0.16 * Math.sin(t * 2.6) + focus * 0.35;

    const halo = g.createRadialGradient(pt.x, pt.y - 4 * u, 0, pt.x, pt.y - 4 * u, 28 * u * pulse);
    halo.addColorStop(0, dark ? "rgba(242,196,90,0.62)" : "rgba(242,196,90,0.52)");
    halo.addColorStop(1, "rgba(242,196,90,0)");
    g.fillStyle = halo;
    g.fillRect(pt.x - 30 * u * pulse, pt.y - 34 * u * pulse, 60 * u * pulse, 60 * u * pulse);

    g.strokeStyle = BRONZE;
    g.lineWidth = 1.5 * u;
    g.beginPath();
    g.ellipse(pt.x, pt.y, 11 * u * pulse, 11 * u * sc.tilt * pulse, 0, 0, TAU);
    g.stroke();

    g.fillStyle = dark ? "#243649" : "#F8F3E8";
    g.fillRect(pt.x - 7 * u, pt.y - 11 * u, 14 * u, 9 * u);
    g.fillStyle = CLAY;
    g.beginPath();
    g.moveTo(pt.x - 8.8 * u, pt.y - 11 * u);
    g.lineTo(pt.x, pt.y - 17 * u);
    g.lineTo(pt.x + 8.8 * u, pt.y - 11 * u);
    g.closePath();
    g.fill();

    const label = `@${options.handle}`;
    const fontPx = Math.round(clamp(12 * u, 11, 14));
    g.font = `600 ${fontPx}px ui-monospace, "SF Mono", Menlo, monospace`;
    const textW = g.measureText(label).width;
    const pillW = textW + 16;
    const pillH = fontPx + 10;
    const pillX = pt.x - pillW / 2;
    const pillY = pt.y - 22 * u - pillH - Math.sin(t * 2.2) * 2;

    g.fillStyle = dark ? "rgba(18,28,40,0.88)" : "rgba(25,71,63,0.92)";
    g.beginPath();
    g.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
    g.fill();
    g.strokeStyle = "rgba(255,229,164,0.6)";
    g.lineWidth = 1;
    g.stroke();

    g.fillStyle = "#FFE5A4";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, pt.x, pillY + pillH / 2 + 0.5);
    g.textAlign = "left";
    g.textBaseline = "alphabetic";

    return pt;
  };

  const renderFrame = (now: number): void => {
    if (dead) return;
    const dt = Math.min(0.05, Math.max(0, (now - prev) / 1000));
    prev = now;
    const t = now / 1000;
    const sc = scene;
    if (!sc) return;

    const dark = readDark();
    const palette = dark ? NIGHT : DAY;
    const flyP = flyStart === undefined ? 0 : clamp((now - flyStart) / 1120);
    const zoomK = flyStart === undefined ? 0 : ease.inOut(clamp((flyP - 0.12) / 0.88));
    const target = groundPoint(sc, sc.R * 0.6, angle);

    g.save();
    g.scale(dpr, dpr);
    g.clearRect(0, 0, sc.W, sc.H);

    if (zoomK > 0.001) {
      const scale = lerp(1, 1.46, zoomK);
      const ox = lerp(sc.W / 2, target.x, zoomK * 0.72);
      const oy = lerp(sc.H / 2, target.y - 16 * sc.unit, zoomK * 0.72);
      g.translate(sc.W / 2, sc.H / 2);
      g.scale(scale, scale);
      g.translate(-ox, -oy);
    }

    drawSky(g, sc, palette, t);
    drawClouds(g, sc, palette, reduced ? 0 : dt);
    drawBirds(g, sc, palette, t, reduced ? 0 : dt);
    drawSeaAndIsland(g, sc, palette, t);
    drawTraffic(g, sc, palette, t, 0.72);
    drawAltars(g, sc, palette, altars, now);
    for (const b of sc.buildings) {
      drawBuilding(g, b, palette, t, 0.82);
    }
    const courtyard = drawCourtyardBeacon(sc, dark, t, flyP);

    if (flyStart !== undefined) {
      const k = ease.inOut(flyP);
      const startX = sc.W * 0.22;
      const startY = sc.H * 0.14;
      const ctrlX = lerp(startX, courtyard.x, 0.56) + sc.R * 0.18;
      const ctrlY = Math.min(startY, courtyard.y) - sc.H * 0.06;
      const inv = 1 - k;
      const fx = inv * inv * startX + 2 * inv * k * ctrlX + k * k * courtyard.x;
      const fy = inv * inv * startY + 2 * inv * k * ctrlY + k * k * (courtyard.y - 14 * sc.unit);
      const fs = lerp(1.25, 0.72, k) * Math.max(0.95, sc.unit * 1.15);
      const tilt = lerp(0.18, -0.06, k) + Math.sin(t * 5) * 0.03;
      drawFlyer(g, fx, fy, fs, t, tilt, 1, 1 - 0.3 * k);
    } else {
      const hoverX = sc.cx + Math.cos(t * 0.32) * sc.R * 0.34;
      const hoverY = sc.horizon * 0.56 + Math.sin(t * 0.64) * 9;
      const hs = Math.max(0.85, sc.unit * 0.92);
      drawFlyer(g, hoverX, hoverY, hs, t, Math.sin(t * 0.5) * 0.08, 0.9, 0.85);
    }

    g.restore();

    if (flyStart !== undefined && flyP >= 1 && flyDone) {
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
    rebuild();
    if (reduced && flyStart === undefined) renderFrame(performance.now());
  };

  window.addEventListener("resize", onResize);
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
      ro?.disconnect();
      mo?.disconnect();
    },
  };
}
