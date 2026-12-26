import { domain } from "@pol/locale/words";
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { useCalm } from "../still.ts";
import type { Slot } from "./motion.ts";
import { both, digits, gather, type Leaving, night as nightScene, ripple } from "./scenes.ts";
import type { Shape } from "./shapes.ts";
import { type Ink, mount, type Scene, waited } from "./stage.ts";

const t = domain("health");

const FLY_MS = 600;
const SHOWN_MS = 300;
const ROOMY = 140;
const CARD = ".h-bone-card, .h-card";
const MARK_GRAINS = 90;

let skies = 0;
export const skyTime = (): number | null => (skies ? waited() : null);

const ONES: readonly Shape[] = ["drop", "heart", "moon"];

const within = (s: Slot, card: Slot): boolean =>
  s.y >= card.y && s.y + s.h <= card.y + card.h + 1 && s.x >= card.x && s.x < card.x + card.w;

function slotsIn(box: HTMLElement): { slots: Slot[]; hero: Slot | null; spot: Slot | null } {
  const at = box.getBoundingClientRect();
  const slotOf = (el: Element): Slot => {
    const r = el.getBoundingClientRect();
    return { x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height };
  };
  const slots: Slot[] = [];
  let hero: Slot | null = null;
  let spot: Slot | null = null;
  for (const el of box.querySelectorAll("i")) {
    const slot = slotOf(el);
    if (!slot.w || !slot.h) continue;
    if (el.classList.contains("h-bone-night")) hero = slot;
    else if (el.hasAttribute("data-spot")) spot = slot;
    else slots.push(slot);
  }
  spot ??= [...box.querySelectorAll(CARD)].map(slotOf).find((s) => s.h >= ROOMY) ?? null;
  return { slots, hero, spot };
}

function sceneFor(box: HTMLElement, shapes: readonly Shape[], night: boolean): Leaving {
  const { slots, hero, spot } = slotsIn(box);
  if (night) return nightScene(hero, slots);
  if (!shapes.length || !spot) return ripple(slots);
  const card = spot;
  return both(gather(shapes, card, slots), ripple(slots.filter((s) => !within(s, card))));
}

const STILL_WAITING = ":scope > :is(.h-bones, .h-rw, .h-bones-b)";

function flyOut(root: HTMLElement, canvas: HTMLCanvasElement, at: Slot, draw: ReturnType<Leaving["leaving"]>, ink: Ink): void {
  const home = root.parentElement;
  if (!home) return;
  const over = document.createElement("canvas");
  const g = over.getContext("2d");
  if (!g) return;
  const { w, h } = at;
  const dense = canvas.width / w;
  requestAnimationFrame((from) => {
    if (root.isConnected || !home.isConnected || home.querySelector(`[role=alert], ${STILL_WAITING}`)) return;
    over.className = "h-dots h-dots-out";
    over.width = canvas.width;
    over.height = canvas.height;
    over.setAttribute("aria-hidden", "true");
    Object.assign(over.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${w}px`, height: `${h}px` });
    home.append(over);
    g.setTransform(dense, 0, 0, dense, 0, 0);
    const step = (now: number): void => {
      const k = (now - from) / FLY_MS;
      if (k >= 1 || !over.isConnected) {
        over.remove();
        return;
      }
      g.clearRect(0, 0, w, h);
      draw(g, k, ink);
      requestAnimationFrame(step);
    };
    step(from);
  });
}

function useScene(ref: RefObject<HTMLCanvasElement | null>, sceneOf: (box: HTMLElement, w: number, h: number) => Scene | Leaving) {
  const calm = useCalm();
  const latest = useRef(sceneOf);
  latest.current = sceneOf;
  useLayoutEffect(() => {
    const canvas = ref.current;
    const box = canvas?.parentElement;
    if (!canvas || !box) return;
    const on = mount(canvas, calm);
    if (!on) return;
    const began = performance.now();
    const root = box.closest<HTMLElement>(".h-bones, .h-rw") ?? box;
    let scene: Scene | Leaving | null = null;
    let at: Slot = { x: 0, y: 0, w: 0, h: 0 };
    let ink: Ink | null = null;
    const fit = (): void => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (!w || !h || (w === at.w && h === at.h)) return;
      const drawn = latest.current(box, w, h);
      scene = drawn;
      const inner = box === root ? { x: 0, y: 0 } : { x: box.offsetLeft, y: box.offsetTop };
      at = { x: inner.x, y: inner.y, w, h };
      on.fit(w, h, {
        paint: (g, s, colors) => {
          ink = colors;
          drawn.paint(g, s, colors);
        },
      });
    };
    fit();
    const size = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    size?.observe(box);
    return () => {
      size?.disconnect();
      const s = waited();
      const place = { ...at, x: root.offsetLeft + at.x, y: root.offsetTop + at.y };
      on.leave();
      if (!calm && ink && scene && "leaving" in scene && performance.now() - began > SHOWN_MS)
        flyOut(root, canvas, place, scene.leaving(s), ink);
    };
  }, [ref, calm]);
}

export function Bones({
  shape,
  night = false,
  inline = false,
  spoken = false,
  children,
}: {
  shape?: Shape | readonly Shape[] | undefined;
  night?: boolean | undefined;
  inline?: boolean;
  spoken?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const shapes = shape === undefined ? [] : typeof shape === "string" ? [shape] : shape;
  useScene(ref, (box) => sceneFor(box, shapes, night));
  const Box = inline ? "span" : "div";
  return (
    <Box className="h-bones-b" aria-hidden={spoken ? undefined : "true"}>
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a canvas is not focusable */}
      <canvas ref={ref} className="h-dots" data-night={night ? "" : undefined} aria-hidden="true" />
      {children}
    </Box>
  );
}

export function DotMark() {
  const ref = useRef<HTMLCanvasElement>(null);
  useScene(ref, (_, w, h) => gather(ONES, { x: 0, y: 0, w, h }, [], MARK_GRAINS));
  return (
    <span className="h-dot-mark" aria-hidden="true">
      <canvas ref={ref} className="h-dots" />
    </span>
  );
}

export function ValueWait() {
  const ref = useRef<HTMLCanvasElement>(null);
  useScene(ref, digits);
  return (
    <span className="h-dot-value">
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a canvas is not focusable */}
      <canvas ref={ref} className="h-dots" aria-hidden="true" />
      <span className="visually-hidden">{t("Loading…")}</span>
    </span>
  );
}

export function BoneNight({ h }: { h: number }) {
  useLayoutEffect(() => {
    skies++;
    return () => {
      skies--;
    };
  }, []);
  return <i className="h-bone-night" style={{ blockSize: h }} />;
}
