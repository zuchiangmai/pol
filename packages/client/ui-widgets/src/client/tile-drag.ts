import { type MouseEvent, type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

export interface TileGrip {
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerLeave: () => void;
  readonly onClickCapture: (event: MouseEvent<HTMLElement>) => void;
}

interface TileArranging<T extends { readonly id: string }> {
  readonly apps: readonly T[];
  readonly dragging: boolean;
  readonly grip: (id: string) => TileGrip;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Session {
  readonly id: string;
  readonly pointer: number;
  readonly el: HTMLElement;
  readonly from: Point;
  readonly grab: Point;
  at: Point;
  shift: Point;
  armed: boolean;
  held: boolean;
  on: boolean;
  quiet: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface TileArrangeOptions<T extends { readonly id: string }> {
  readonly apps: readonly T[];
  readonly allIds?: readonly string[] | undefined;
  readonly signed: boolean;
  readonly editing: boolean;
  readonly holdMs: number;
  readonly zone: string;
  readonly onHold?: (() => void) | undefined;
  readonly commit: (order: readonly string[]) => void;
}

const HOLD_SLOP = 10;
const DRAG_SLOP = 6;
const SETTLE_MS = 220;
const SWALLOW_MS = 400;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const MOVE = "desk-tile-arrange";

const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function slide(el: HTMLElement, by: Point): Animation | undefined {
  if (reducedMotion() || (Math.abs(by.x) < 1 && Math.abs(by.y) < 1) || typeof el.animate !== "function") return undefined;
  return el.animate([{ translate: `${by.x}px ${by.y}px` }, { translate: "0px 0px" }], { duration: SETTLE_MS, easing: EASE, id: MOVE });
}

function placesNow(zone: string): Map<string, DOMRect> {
  return new Map([...document.querySelectorAll<HTMLElement>(zone)].map((el) => [el.dataset.appId ?? "", el.getBoundingClientRect()]));
}

function follow(d: Session): void {
  const r = d.el.getBoundingClientRect();
  d.shift = { x: d.at.x - d.grab.x - (r.left - d.shift.x), y: d.at.y - d.grab.y - (r.top - d.shift.y) };
  d.el.style.translate = `${d.shift.x}px ${d.shift.y}px`;
}

export function useTileArrange<T extends { readonly id: string }>({
  apps,
  allIds,
  signed,
  editing,
  holdMs,
  zone,
  onHold,
  commit,
}: TileArrangeOptions<T>): TileArranging<T> {
  const [order, setOrder] = useState<readonly string[] | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const orderNow = useRef<readonly string[] | undefined>(undefined);
  const appsNow = useRef(apps);
  appsNow.current = apps;
  const allIdsNow = useRef(allIds);
  allIdsNow.current = allIds;
  const active = useRef<Session | undefined>(undefined);
  const before = useRef<Map<string, DOMRect> | undefined>(undefined);
  const swallowedAt = useRef(Number.NEGATIVE_INFINITY);

  const reorder = (next: readonly string[] | undefined): void => {
    orderNow.current = next;
    setOrder(next);
  };

  useEffect(
    () => () => {
      clearTimeout(active.current?.timer);
      active.current = undefined;
    },
    [],
  );

  useLayoutEffect(() => {
    const was = before.current;
    if (!was) return;
    before.current = undefined;
    const dragged = active.current?.on ? active.current.el : undefined;
    for (const el of document.querySelectorAll<HTMLElement>(zone)) {
      if (el === dragged) continue;
      const first = was.get(el.dataset.appId ?? "");
      if (!first) continue;
      for (const running of el.getAnimations?.() ?? []) if (running.id === MOVE) running.cancel();
      const last = el.getBoundingClientRect();
      slide(el, { x: first.left - last.left, y: first.top - last.top });
    }
    if (active.current?.on) follow(active.current);
  });

  const shown = useMemo(() => {
    if (!order) return apps;
    const byId = new Map(apps.map((app) => [app.id, app]));
    return [...order.flatMap((id) => byId.get(id) ?? []), ...apps.filter((app) => !order.includes(app.id))];
  }, [apps, order]);

  const hit = (d: Session): void => {
    if (performance.now() < d.quiet || typeof document.elementsFromPoint !== "function") return;
    const under = document
      .elementsFromPoint(d.at.x, d.at.y)
      .map((el) => el.closest<HTMLElement>(zone))
      .find((el): el is HTMLElement => el !== null && el !== d.el);
    if (!under) return;
    const targetId = under.dataset.appId ?? "";
    const ids = orderNow.current ?? appsNow.current.map((app) => app.id);
    const fromIdx = ids.indexOf(d.id);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const next = ids.filter((id) => id !== d.id);
    next.splice(toIdx, 0, d.id);
    if (next.join(" ") === ids.join(" ")) return;
    d.quiet = performance.now() + SETTLE_MS;
    before.current = placesNow(zone);
    reorder(next);
  };

  const end = (d: Session, keep: boolean): void => {
    clearTimeout(d.timer);
    d.timer = undefined;
    active.current = undefined;
    d.el.removeAttribute("data-held");
    if (d.held || d.on) swallowedAt.current = performance.now();
    if (!d.on) {
      if (d.el.hasPointerCapture?.(d.pointer)) d.el.releasePointerCapture?.(d.pointer);
      return;
    }
    if (d.el.hasPointerCapture?.(d.pointer)) d.el.releasePointerCapture?.(d.pointer);
    d.el.style.translate = "";
    const settle = slide(d.el, d.shift);
    const done = (): void => d.el.removeAttribute("data-dragging");
    if (settle) settle.finished.then(done, done);
    else done();
    setDragging(false);
    const kept = orderNow.current;
    if (keep && kept) {
      const rest = allIdsNow.current;
      const full = rest ? [...kept, ...rest.filter((id) => !kept.includes(id))] : kept;
      commit(full);
    } else if (kept) {
      before.current = placesNow(zone);
    }
    reorder(undefined);
  };

  return {
    apps: shown,
    dragging,
    grip: (id) => ({
      onPointerDown: (event) => {
        if (!signed || event.button !== 0 || active.current !== undefined) return;
        const r = event.currentTarget.getBoundingClientRect();
        const at = { x: event.clientX, y: event.clientY };
        const el = event.currentTarget;
        const session: Session = {
          id,
          pointer: event.pointerId,
          el,
          from: at,
          grab: { x: at.x - r.left, y: at.y - r.top },
          at,
          shift: { x: 0, y: 0 },
          armed: editing,
          held: false,
          on: false,
          quiet: 0,
          timer: undefined,
        };
        active.current = session;
        if (editing) {
          event.stopPropagation();
          return;
        }
        session.timer = setTimeout(() => {
          session.timer = undefined;
          session.armed = true;
          session.held = true;
          swallowedAt.current = performance.now();
          el.setAttribute("data-held", "");
          el.setPointerCapture?.(session.pointer);
          onHold?.();
        }, holdMs);
      },
      onPointerMove: (event) => {
        const d = active.current;
        if (!d || d.pointer !== event.pointerId) return;
        d.at = { x: event.clientX, y: event.clientY };
        const dist = Math.hypot(d.at.x - d.from.x, d.at.y - d.from.y);
        if (!d.armed) {
          if (dist > HOLD_SLOP) {
            clearTimeout(d.timer);
            active.current = undefined;
          }
          return;
        }
        if (!d.on) {
          if (dist <= DRAG_SLOP) return;
          d.on = true;
          swallowedAt.current = performance.now();
          d.el.removeAttribute("data-held");
          d.el.setAttribute("data-dragging", "");
          d.el.setPointerCapture?.(d.pointer);
          setDragging(true);
        }
        event.preventDefault();
        follow(d);
        hit(d);
      },
      onPointerUp: (event) => {
        const d = active.current;
        if (d && d.pointer === event.pointerId) end(d, true);
      },
      onPointerCancel: (event) => {
        const d = active.current;
        if (d && d.pointer === event.pointerId) end(d, false);
      },
      onPointerLeave: () => {
        const d = active.current;
        if (d && !d.armed) {
          clearTimeout(d.timer);
          active.current = undefined;
        }
      },
      onClickCapture: (event) => {
        if (!editing && performance.now() - swallowedAt.current >= SWALLOW_MS) return;
        swallowedAt.current = Number.NEGATIVE_INFINITY;
        event.preventDefault();
        event.stopPropagation();
      },
    }),
  };
}
