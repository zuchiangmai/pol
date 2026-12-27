import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { useCalm } from "../still.ts";
import type { Slot } from "./motion.ts";
import { gather, type Leaving, night } from "./scenes.ts";
import type { Shape } from "./shapes.ts";
import { type Ink, mount, type Scene, waited } from "./stage.ts";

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

function figureIn(box: HTMLElement, shapes: readonly Shape[]): Leaving | null {
  const at = box.getBoundingClientRect();
  const slotOf = (el: Element): Slot => {
    const r = el.getBoundingClientRect();
    return { x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height };
  };
  const marked = box.querySelector("i[data-spot]");
  const place = marked ? slotOf(marked) : [...box.querySelectorAll(CARD)].map(slotOf).find((s) => s.h >= ROOMY);
  if (!place?.w || !place.h) return null;
  const seats: Slot[] = [];
  for (const el of box.querySelectorAll("i")) {
    const slot = slotOf(el);
    const under = within(slot, place);
    el.toggleAttribute("data-under", under);
    if (under && el !== marked && slot.w && slot.h) seats.push(slot);
  }
  return gather(shapes, place, seats);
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
    Object.assign(over.style, { left: "0", top: "0", width: `${w}px`, height: `${h}px` });
    home.append(over);
    const zero = over.getBoundingClientRect();
    const around = home.getBoundingClientRect();
    Object.assign(over.style, { left: `${around.left + at.x - zero.left}px`, top: `${around.top + at.y - zero.top}px` });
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

function useScene(
  ref: RefObject<HTMLCanvasElement | null>,
  sceneOf: (box: HTMLElement, w: number, h: number) => Scene | Leaving | null,
  look = "",
) {
  const calm = useCalm();
  const latest = useRef(sceneOf);
  latest.current = sceneOf;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new look needs a new picture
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
      if (!drawn) return;
      scene = drawn;
      at = { x: 0, y: 0, w, h };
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
      const seen = canvas.getBoundingClientRect();
      const around = root.parentElement?.getBoundingClientRect();
      const place = { ...at, x: seen.left - (around?.left ?? 0), y: seen.top - (around?.top ?? 0) };
      on.leave();
      if (!calm && ink && scene && "leaving" in scene && performance.now() - began > SHOWN_MS)
        flyOut(root, canvas, place, scene.leaving(s), ink);
    };
  }, [ref, calm, look]);
}

function Figure({ shapes }: { shapes: readonly Shape[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScene(ref, (box) => figureIn(box, shapes), shapes.join(" "));
  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: a canvas is not focusable
  return <canvas ref={ref} className="h-dots" aria-hidden="true" />;
}

export function Bones({
  shape,
  inline = false,
  spoken = false,
  children,
}: {
  shape?: Shape | readonly Shape[] | undefined;
  inline?: boolean;
  spoken?: boolean;
  children: ReactNode;
}) {
  const Box = inline ? "span" : "div";
  return (
    <Box className="h-bones-b" aria-hidden={spoken ? undefined : "true"}>
      {shape ? <Figure shapes={typeof shape === "string" ? [shape] : shape} /> : null}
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

export function BoneNight({ h }: { h: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScene(ref, (_, w, tall) => night(w, tall));
  useLayoutEffect(() => {
    skies++;
    return () => {
      skies--;
    };
  }, []);
  return (
    <div className="h-bone-night" style={{ blockSize: h }}>
      <canvas ref={ref} className="h-dots" />
    </div>
  );
}
