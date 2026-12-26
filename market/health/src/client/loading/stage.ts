export interface Ink {
  main: string;
  spark: string;
  stages: readonly string[];
}

export interface Scene {
  paint(g: CanvasRenderingContext2D, s: number, ink: Ink): void;
}

interface Layer {
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  scene: Scene;
  still: boolean;
  seen: boolean;
  dirty: boolean;
  ink: Ink | null;
  inkAt: number;
  w: number;
  h: number;
}

const FRAME_MS = 30;
const INK_MS = 1_000;
const SAME_WAIT_MS = 500;
const STILL_S = 0.4;
const DENSEST = 2;
const MOST_PIXELS = 8_000_000;

const layers = new Set<Layer>();
let frame = 0;
let last = 0;
let origin = 0;
let left = Number.NEGATIVE_INFINITY;

const now = (): number => performance.now();
export const waited = (): number => (now() - origin) / 1000;

const inkOf = (el: Element): Ink => {
  const css = getComputedStyle(el);
  const pick = (name: string): string => css.getPropertyValue(name).trim() || css.color;
  return { main: css.color, spark: pick("--h-spark"), stages: ["awake", "rem", "light", "deep"].map((s) => pick(`--h-st-${s}`)) };
};

function draw(l: Layer, at: number): void {
  if (!l.ink || at - l.inkAt > INK_MS) {
    l.ink = inkOf(l.canvas);
    l.inkAt = at;
  }
  l.g.clearRect(0, 0, l.w, l.h);
  try {
    l.scene.paint(l.g, l.still ? STILL_S : waited(), l.ink);
  } catch (e) {
    layers.delete(l);
    l.g.clearRect(0, 0, l.w, l.h);
    delete l.canvas.dataset.on;
    console.warn("health: a waiting picture could not be drawn", e);
    return;
  }
  l.g.globalAlpha = 1;
  l.dirty = false;
  if (l.canvas.dataset.on === undefined) l.canvas.dataset.on = "";
}

function run(at: number): void {
  frame = 0;
  if (at - last >= FRAME_MS) {
    last = at;
    for (const l of layers) if (l.seen && l.w && l.h && (!l.still || l.dirty || at - l.inkAt > INK_MS)) draw(l, at);
  }
  start();
}

function start(): void {
  if (!frame && layers.size) frame = requestAnimationFrame(run);
}

interface Mounted {
  fit(w: number, h: number, scene: Scene): void;
  leave(): void;
}

export function mount(canvas: HTMLCanvasElement, still: boolean): Mounted | null {
  const g = canvas.getContext("2d");
  if (!g) return null;
  if (!layers.size && now() - left > SAME_WAIT_MS) origin = now();
  const layer: Layer = { canvas, g, scene: { paint: () => {} }, still, seen: true, dirty: true, ink: null, inkAt: 0, w: 0, h: 0 };
  layers.add(layer);
  const eye =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((seen) => {
          layer.seen = seen.at(-1)?.isIntersecting ?? true;
        })
      : null;
  eye?.observe(canvas);
  start();
  return {
    fit(w, h, scene) {
      const dense = Math.min(devicePixelRatio || 1, DENSEST, Math.sqrt(MOST_PIXELS / (w * h)));
      canvas.width = Math.round(w * dense);
      canvas.height = Math.round(h * dense);
      g.setTransform(dense, 0, 0, dense, 0, 0);
      Object.assign(layer, { w, h, scene, dirty: true });
    },
    leave() {
      eye?.disconnect();
      layers.delete(layer);
      left = now();
      if (!layers.size && frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    },
  };
}
