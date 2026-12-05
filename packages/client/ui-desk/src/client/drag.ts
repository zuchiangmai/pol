import { type MouseEvent, type PointerEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fitsOn, type ScreenGrid, type ShownPage, shapesOf } from "../home.ts";
import type { WidgetOffer, WidgetShape } from "../model.ts";

/** How many columns and rows of a page a widget of this shape covers, where the home is drawn. */
export type Spans = (shape: WidgetShape) => readonly [columns: number, rows: number];

interface ArrangeTo {
  readonly order: (page: string, ids: readonly string[]) => void;
  readonly size: (id: string, shape: WidgetShape, animate: boolean) => void;
}

/** What a widget's place is handed for a pointer to move it. */
export interface Grip {
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
}

/** What a widget's corner is handed: dragged, it gives the widget the shape nearest the pointer; clicked, the next one. */
export interface Sizer extends Grip {
  readonly onClick: (event: MouseEvent<HTMLElement>) => void;
}

/** The home of pages while the person arranges it. */
export interface Arranging {
  /** The pages as the drag or the resizing under way would leave them. */
  readonly pages: readonly ShownPage[];
  readonly grip: (page: string, id: string) => Grip;
  /** The shapes a widget may be given here: one for each footprint, so that every step changes what is seen. */
  readonly sizes: (widget: WidgetOffer) => readonly WidgetShape[];
  readonly sizer: (widget: WidgetOffer) => Sizer;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Moving {
  readonly id: string;
  readonly page: string;
  readonly pointer: number;
  readonly el: HTMLElement;
  readonly from: Point;
  readonly grab: Point;
  at: Point;
  shift: Point;
  on: boolean;
  quiet: number;
}

interface Sizing {
  readonly widget: WidgetOffer;
  readonly pointer: number;
  readonly from: Point;
  readonly base: DOMRect;
  readonly gap: Point;
  on: boolean;
}

interface Order {
  readonly page: string;
  readonly ids: readonly string[];
}

interface Sized {
  readonly id: string;
  readonly shape: WidgetShape;
}

const SLOP = 6;
const SETTLE_MS = 240;
const CLICK_MS = 400;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const PLACES = "#desk .card-place[data-id]";
const MOVE = "desk-arrange";

const still = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

function slide(el: HTMLElement, by: Point): Animation | undefined {
  if (still() || (Math.abs(by.x) < 1 && Math.abs(by.y) < 1)) return undefined;
  return el.animate([{ translate: `${by.x}px ${by.y}px` }, { translate: "0px 0px" }], { duration: SETTLE_MS, easing: EASE, id: MOVE });
}

function placesNow(): Map<string, DOMRect> {
  return new Map([...document.querySelectorAll<HTMLElement>(PLACES)].map((el) => [el.dataset.id ?? "", el.getBoundingClientRect()]));
}

function follow(d: Moving): void {
  const r = d.el.getBoundingClientRect();
  d.shift = { x: d.at.x - d.grab.x - (r.left - d.shift.x), y: d.at.y - d.grab.y - (r.top - d.shift.y) };
  d.el.style.translate = `${d.shift.x}px ${d.shift.y}px`;
}

function distinct(shapes: readonly WidgetShape[], current: WidgetShape, spans: Spans): readonly WidgetShape[] {
  const by = new Map<string, WidgetShape>();
  for (const shape of shapes) {
    const key = spans(shape).join("x");
    if (!by.has(key) || shape === current) by.set(key, shape);
  }
  const kept = new Set(by.values());
  return shapes.filter((shape) => kept.has(shape));
}

/**
 * Dragging and resizing the widgets of a home of pages while it is edited. A widget dragged past SLOP follows the
 * pointer, and the others of its page make room as it passes them, sliding to their new places; let go, it settles in
 * its place and the page's order is kept (`to.order`). A widget's corner dragged gives it, as it goes, the shape whose
 * size is nearest the pointer's, kept when let go; clicked, it gives the next shape, which the page's view transition
 * draws (`to.size`). A page of the home is one screen of `grid`: a widget is offered only the shapes its page has room
 * for.
 */
export function useArrange(pages: readonly ShownPage[], editing: boolean, grid: ScreenGrid, to: ArrangeTo): Arranging {
  const spans = grid.spans;
  const [order, setOrder] = useState<Order | undefined>(undefined);
  const [sized, setSized] = useState<Sized | undefined>(undefined);
  const orderNow = useRef(order);
  const sizedNow = useRef(sized);
  const moving = useRef<Moving | undefined>(undefined);
  const sizing = useRef<Sizing | undefined>(undefined);
  const swallowed = useRef(Number.NEGATIVE_INFINITY);
  const before = useRef<Map<string, DOMRect> | undefined>(undefined);

  const reorder = (next: Order | undefined): void => {
    orderNow.current = next;
    setOrder(next);
  };
  const resize = (next: Sized | undefined): void => {
    sizedNow.current = next;
    setSized(next);
  };

  useLayoutEffect(() => {
    const was = before.current;
    if (!was) return;
    before.current = undefined;
    const dragged = moving.current?.on ? moving.current.el : undefined;
    for (const el of document.querySelectorAll<HTMLElement>(PLACES)) {
      if (el === dragged) continue;
      const first = was.get(el.dataset.id ?? "");
      if (!first) continue;
      for (const running of el.getAnimations()) if (running.id === MOVE) running.cancel();
      const last = el.getBoundingClientRect();
      slide(el, { x: first.left - last.left, y: first.top - last.top });
    }
    if (moving.current?.on) follow(moving.current);
  });

  const shown = useMemo(
    () =>
      pages.map((page): ShownPage => {
        let widgets = page.widgets;
        if (order?.page === page.id) {
          const byId = new Map(widgets.map((widget) => [widget.id, widget]));
          widgets = [...order.ids.flatMap((id) => byId.get(id) ?? []), ...widgets.filter((widget) => !order.ids.includes(widget.id))];
        }
        if (sized) widgets = widgets.map((widget) => (widget.id === sized.id ? { ...widget, shape: sized.shape } : widget));
        return widgets === page.widgets ? page : { ...page, widgets };
      }),
    [pages, order, sized],
  );

  const idsOn = (page: string): readonly string[] =>
    orderNow.current?.page === page
      ? orderNow.current.ids
      : (pages.find((one) => one.id === page)?.widgets.map((widget) => widget.id) ?? []);

  const hit = (d: Moving): void => {
    if (performance.now() < d.quiet) return;
    const under = document
      .elementsFromPoint(d.at.x, d.at.y)
      .map((el) => el.closest<HTMLElement>(PLACES))
      .find((el): el is HTMLElement => el !== null && el !== d.el && el.dataset.page === d.page);
    if (!under) return;
    const ids = idsOn(d.page);
    const rest = ids.filter((id) => id !== d.id);
    const at = rest.indexOf(under.dataset.id ?? "");
    if (at < 0) return;
    const r = under.getBoundingClientRect();
    const cut = at + (d.at.x > r.left + r.width / 2 ? 1 : 0);
    const next = [...rest.slice(0, cut), d.id, ...rest.slice(cut)];
    if (next.join(" ") === ids.join(" ")) return;
    d.quiet = performance.now() + SETTLE_MS;
    before.current = placesNow();
    reorder({ page: d.page, ids: next });
  };

  const end = (d: Moving, keep: boolean): void => {
    moving.current = undefined;
    if (!d.on) return;
    if (d.el.hasPointerCapture(d.pointer)) d.el.releasePointerCapture(d.pointer);
    d.el.style.translate = "";
    const settle = slide(d.el, d.shift);
    const done = (): void => d.el.removeAttribute("data-dragging");
    if (settle) settle.finished.then(done, done);
    else done();
    const kept = orderNow.current;
    if (keep && kept) to.order(kept.page, kept.ids);
    else if (kept) before.current = placesNow();
    reorder(undefined);
  };

  const sizes = (widget: WidgetOffer): readonly WidgetShape[] => {
    const on = pages.find((page) => page.widgets.some((one) => one.id === widget.id))?.widgets ?? [widget];
    const room = (shape: WidgetShape): boolean =>
      shape === widget.shape ||
      fitsOn(
        on.map((one) => (one.id === widget.id ? { ...one, shape } : one)),
        grid,
      );
    return distinct(shapesOf(widget), widget.shape, spans).filter(room);
  };

  const nearest = (s: Sizing, width: number, height: number): WidgetShape => {
    const [columns, rows] = spans(s.widget.shape);
    const unit = { x: (s.base.width - (columns - 1) * s.gap.x) / columns, y: (s.base.height - (rows - 1) * s.gap.y) / rows };
    let best: { shape: WidgetShape; off: number } = { shape: s.widget.shape, off: Number.POSITIVE_INFINITY };
    for (const shape of sizes(s.widget)) {
      const [c, r] = spans(shape);
      const off = Math.abs(c * unit.x + (c - 1) * s.gap.x - width) + Math.abs(r * unit.y + (r - 1) * s.gap.y - height);
      if (off < best.off) best = { shape, off };
    }
    return best.shape;
  };

  return {
    pages: shown,
    sizes,
    grip: (page, id) => ({
      onPointerDown: (event) => {
        if (!editing || event.button !== 0 || moving.current || sizing.current) return;
        if (event.target instanceof Element && event.target.closest(".card-remove, .card-size")) return;
        const r = event.currentTarget.getBoundingClientRect();
        const at = { x: event.clientX, y: event.clientY };
        moving.current = {
          id,
          page,
          pointer: event.pointerId,
          el: event.currentTarget,
          from: at,
          grab: { x: at.x - r.left, y: at.y - r.top },
          at,
          shift: { x: 0, y: 0 },
          on: false,
          quiet: 0,
        };
      },
      onPointerMove: (event) => {
        const d = moving.current;
        if (!d || d.pointer !== event.pointerId) return;
        d.at = { x: event.clientX, y: event.clientY };
        if (!d.on) {
          if (Math.hypot(d.at.x - d.from.x, d.at.y - d.from.y) <= SLOP) return;
          d.on = true;
          d.el.setPointerCapture(d.pointer);
          d.el.setAttribute("data-dragging", "");
        }
        event.preventDefault();
        follow(d);
        hit(d);
      },
      onPointerUp: (event) => {
        const d = moving.current;
        if (d && d.pointer === event.pointerId) end(d, true);
      },
      onPointerCancel: (event) => {
        const d = moving.current;
        if (d && d.pointer === event.pointerId) end(d, false);
      },
    }),
    sizer: (widget) => ({
      onPointerDown: (event) => {
        swallowed.current = Number.NEGATIVE_INFINITY;
        if (event.button !== 0 || moving.current) return;
        event.stopPropagation();
        const place = event.currentTarget.closest<HTMLElement>(PLACES);
        const grid = place?.parentElement;
        if (!place || !grid) return;
        const style = getComputedStyle(grid);
        event.currentTarget.setPointerCapture(event.pointerId);
        sizing.current = {
          widget,
          pointer: event.pointerId,
          from: { x: event.clientX, y: event.clientY },
          base: place.getBoundingClientRect(),
          gap: { x: Number.parseFloat(style.columnGap) || 0, y: Number.parseFloat(style.rowGap) || 0 },
          on: false,
        };
      },
      onPointerMove: (event) => {
        const s = sizing.current;
        if (!s || s.pointer !== event.pointerId) return;
        const by = { x: event.clientX - s.from.x, y: event.clientY - s.from.y };
        if (!s.on && Math.hypot(by.x, by.y) <= SLOP) return;
        s.on = true;
        const shape = nearest(s, s.base.width + by.x, s.base.height + by.y);
        if (shape === (sizedNow.current?.shape ?? s.widget.shape)) return;
        before.current = placesNow();
        resize({ id: s.widget.id, shape });
      },
      onPointerUp: (event) => {
        const s = sizing.current;
        if (!s || s.pointer !== event.pointerId) return;
        sizing.current = undefined;
        if (!s.on) return;
        swallowed.current = performance.now();
        const chosen = sizedNow.current;
        if (chosen && chosen.shape !== s.widget.shape) to.size(chosen.id, chosen.shape, false);
        resize(undefined);
      },
      onPointerCancel: (event) => {
        const s = sizing.current;
        if (!s || s.pointer !== event.pointerId) return;
        sizing.current = undefined;
        before.current = placesNow();
        resize(undefined);
      },
      onClick: (event) => {
        event.stopPropagation();
        if (performance.now() - swallowed.current < CLICK_MS) {
          swallowed.current = Number.NEGATIVE_INFINITY;
          return;
        }
        const all = sizes(widget);
        const next = all[(all.indexOf(widget.shape) + 1) % all.length];
        if (next !== undefined && next !== widget.shape) to.size(widget.id, next, true);
      },
    }),
  };
}
