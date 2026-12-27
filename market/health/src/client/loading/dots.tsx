import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { useCalm } from "../still.ts";
import type { Slot } from "./motion.ts";
import { gather, night } from "./scenes.ts";
import type { Shape } from "./shapes.ts";
import { mount, type Scene, waited } from "./stage.ts";

const ROOMY = 140;
const CARD = ".h-bone-card, .h-card";
const MARK_GRAINS = 90;

let skies = 0;
export const skyTime = (): number | null => (skies ? waited() : null);

const ONES: readonly Shape[] = ["drop", "heart", "moon"];

const within = (s: Slot, card: Slot): boolean =>
  s.y >= card.y && s.y + s.h <= card.y + card.h + 1 && s.x >= card.x && s.x < card.x + card.w;

function figureIn(box: HTMLElement, shapes: readonly Shape[]): Scene | null {
  const at = box.getBoundingClientRect();
  const slotOf = (el: Element): Slot => {
    const r = el.getBoundingClientRect();
    return { x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height };
  };
  const marked = box.querySelector("i[data-spot]");
  const place = marked ? slotOf(marked) : [...box.querySelectorAll(CARD)].map(slotOf).find((s) => s.h >= ROOMY);
  if (!place?.w || !place.h) return null;
  for (const el of box.querySelectorAll("i")) {
    el.toggleAttribute("data-under", within(slotOf(el), place));
  }
  return gather(shapes, place);
}

function useScene(ref: RefObject<HTMLCanvasElement | null>, sceneOf: (box: HTMLElement, w: number, h: number) => Scene | null, look = "") {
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
    let at = { w: 0, h: 0 };
    const fit = (): void => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (!w || !h || (w === at.w && h === at.h)) return;
      const drawn = latest.current(box, w, h);
      if (!drawn) return;
      at = { w, h };
      on.fit(w, h, drawn);
    };
    fit();
    const size = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    size?.observe(box);
    return () => {
      size?.disconnect();
      on.leave();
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
  useScene(ref, (_, w, h) => gather(ONES, { x: 0, y: 0, w, h }, MARK_GRAINS));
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
