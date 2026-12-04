import { type KeyboardEvent, type MouseEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** How long a finger rests on a cell before it lifts; moving further than SLOP first scrolls instead. */
const HOLD_MS = 500;
const SLOP = 10;
/** How far the mouse moves with its button down before the cell lifts. */
const NUDGE = 6;
/** How near an edge of the scrolling area the pointer scrolls it, and how fast at the very edge, per frame. */
const EDGE = 64;
const SPEED = 18;
const SLIDE_MS = 200;
const EASE = "cubic-bezier(.2, 0, 0, 1)";

/** What the wall says aloud as a cell moves by keyboard: lifted, moved, put down, or put back. */
export type SortSay =
  | { readonly kind: "lift"; readonly id: string }
  | { readonly kind: "move" | "drop"; readonly id: string; readonly n: number; readonly total: number }
  | { readonly kind: "cancel" };

interface Wait {
  readonly id: string;
  readonly pointer: number;
  readonly x: number;
  readonly y: number;
  readonly touch: boolean;
  readonly timer: ReturnType<typeof setTimeout> | undefined;
}

interface Lift {
  readonly id: string;
  readonly from: readonly string[];
  readonly keys: boolean;
  grabX: number;
  grabY: number;
  px: number;
  py: number;
  skip: string | null;
}

export interface Sort {
  /** The ids in the order to draw them now. */
  readonly ids: readonly string[];
  /** The id of the cell that is lifted, if one is. */
  readonly lifted: string | null;
  readonly say: SortSay | null;
  readonly bind: {
    readonly ref: (el: HTMLDivElement | null) => void;
    readonly onPointerDown: (e: PointerEvent) => void;
    readonly onPointerMove: (e: PointerEvent) => void;
    readonly onPointerUp: () => void;
    readonly onPointerCancel: () => void;
    readonly onClickCapture: (e: MouseEvent) => void;
    readonly onContextMenu: (e: MouseEvent) => void;
    readonly onDragStart: (e: MouseEvent) => void;
    readonly onKeyDown: (e: KeyboardEvent) => void;
  };
}

const still = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const cellsIn = (wall: HTMLElement): HTMLElement[] => [...wall.querySelectorAll<HTMLElement>(":scope > [data-block]")];

const idOf = (el: Element | null): string | undefined => (el instanceof HTMLElement ? el.dataset.block : undefined);

function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** Keeps the pointer's moves coming to `el` even outside it; a pointer that has already ended is left alone. */
function capture(el: HTMLElement | null, pointer: number): void {
  try {
    el?.setPointerCapture(pointer);
  } catch {
    return;
  }
}

const moved = (ids: readonly string[], id: string, to: number): string[] => {
  const rest = ids.filter((x) => x !== id);
  rest.splice(to, 0, id);
  return rest;
};

/**
 * Lets the cells of a wall be put in a new order: a finger rests on a cell, or the mouse presses one and moves, and the
 * cell follows it while the others slide out of its way; letting go calls `move` with the cell and the one it now stands
 * before (null: last). On a focused cell Space lifts it, the arrow keys move it, Space puts it down and Escape puts it
 * back. With no `move`, nothing lifts.
 */
export function useSort(ids: readonly string[], move: ((id: string, before: string | null) => Promise<void>) | undefined): Sort {
  const [held, setHeld] = useState<readonly string[] | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const [say, setSay] = useState<SortSay | null>(null);
  const wall = useRef<HTMLDivElement | null>(null);
  const wait = useRef<Wait | null>(null);
  const lift = useRef<Lift | null>(null);
  const swallow = useRef(false);
  const drawn = useRef<readonly string[]>(ids);
  const was = useRef(new Map<string, { readonly x: number; readonly y: number }>());
  const frame = useRef(0);
  const shown = held ?? ids;
  drawn.current = shown;

  const follow = useCallback((): void => {
    const l = lift.current;
    const w = wall.current;
    if (!l || l.keys || !w) return;
    const el = cellsIn(w).find((x) => x.dataset.block === l.id);
    if (!el) return;
    const r = w.getBoundingClientRect();
    el.style.transform = `translate(${l.px - r.left - l.grabX - el.offsetLeft}px, ${l.py - r.top - l.grabY - el.offsetTop}px)`;
  }, []);

  const place = useCallback((): void => {
    const l = lift.current;
    const w = wall.current;
    if (!l || !w) return;
    const r = w.getBoundingClientRect();
    const x = l.px - r.left;
    const y = l.py - r.top;
    const over = cellsIn(w).find(
      (el) => x >= el.offsetLeft && x < el.offsetLeft + el.offsetWidth && y >= el.offsetTop && y < el.offsetTop + el.offsetHeight,
    );
    const id = idOf(over ?? null);
    if (id === undefined || id === l.id) {
      l.skip = null;
      follow();
      return;
    }
    if (id === l.skip) {
      follow();
      return;
    }
    l.skip = id;
    setHeld(moved(drawn.current, l.id, drawn.current.indexOf(id)));
  }, [follow]);

  useLayoutEffect(() => {
    const w = wall.current;
    if (!w) return;
    const now = new Map<string, { readonly x: number; readonly y: number }>();
    const slide = lifted !== null || held !== null;
    for (const el of cellsIn(w)) {
      const id = el.dataset.block ?? "";
      const at = { x: el.offsetLeft, y: el.offsetTop };
      now.set(id, at);
      const old = was.current.get(id);
      if (!slide || !old || id === lift.current?.id || still()) continue;
      const dx = old.x - at.x;
      const dy = old.y - at.y;
      if (dx !== 0 || dy !== 0)
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: EASE });
    }
    was.current = now;
    follow();
  });

  const tick = useCallback((): void => {
    const l = lift.current;
    const w = wall.current;
    if (!l || l.keys || !w) return;
    const s = scrollerOf(w);
    const top = s === document.scrollingElement ? 0 : s.getBoundingClientRect().top;
    const bottom = s === document.scrollingElement ? innerHeight : s.getBoundingClientRect().bottom;
    const by =
      l.py < top + EDGE
        ? -Math.ceil(((top + EDGE - l.py) / EDGE) * SPEED)
        : l.py > bottom - EDGE
          ? Math.ceil(((l.py - bottom + EDGE) / EDGE) * SPEED)
          : 0;
    if (by !== 0) {
      s.scrollTop += by;
      place();
    }
    frame.current = requestAnimationFrame(tick);
  }, [place]);

  const start = useCallback(
    (id: string, keys: boolean, px = 0, py = 0): void => {
      const w = wall.current;
      const el = w ? cellsIn(w).find((x) => x.dataset.block === id) : undefined;
      if (!w || !el) return;
      const r = w.getBoundingClientRect();
      lift.current = {
        id,
        from: drawn.current,
        keys,
        grabX: px - r.left - el.offsetLeft,
        grabY: py - r.top - el.offsetTop,
        px,
        py,
        skip: null,
      };
      swallow.current = !keys;
      setLifted(id);
      if (keys) setSay({ kind: "lift", id });
      else {
        navigator.vibrate?.(10);
        frame.current = requestAnimationFrame(tick);
      }
    },
    [tick],
  );

  const end = useCallback(
    (keep: boolean): void => {
      const l = lift.current;
      const w = wall.current;
      cancelAnimationFrame(frame.current);
      if (wait.current?.timer) clearTimeout(wait.current.timer);
      wait.current = null;
      if (!l) return;
      lift.current = null;
      const el = w ? cellsIn(w).find((x) => x.dataset.block === l.id) : undefined;
      if (el?.style.transform) {
        const from = el.style.transform;
        el.style.transform = "";
        if (!still()) el.animate([{ transform: from }, { transform: "none" }], { duration: SLIDE_MS, easing: EASE });
      }
      setLifted(null);
      const order = keep ? drawn.current : l.from;
      const at = order.indexOf(l.id);
      if (l.keys) setSay(keep ? { kind: "drop", id: l.id, n: at + 1, total: order.length } : { kind: "cancel" });
      if (!keep || !move || order.every((x, i) => x === l.from[i])) {
        setHeld(null);
        return;
      }
      setHeld(order);
      move(l.id, order[at + 1] ?? null).finally(() => setHeld(null));
    },
    [move],
  );

  useEffect(() => {
    const w = wall.current;
    if (!w) return;
    const hold = (e: TouchEvent): void => {
      if (lift.current && !lift.current.keys && e.cancelable) e.preventDefault();
    };
    w.addEventListener("touchmove", hold, { passive: false });
    return () => w.removeEventListener("touchmove", hold);
  });

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const bind: Sort["bind"] = {
    ref: (el) => {
      wall.current = el;
    },
    onPointerDown: (e) => {
      swallow.current = false;
      if (!move || e.button !== 0 || lift.current) return;
      const target = e.target as Element;
      if (target.closest(".ar-check")) return;
      const id = idOf(target.closest("[data-block]"));
      if (id === undefined) return;
      const touch = e.pointerType !== "mouse";
      const pointer = e.pointerId;
      const { clientX: x, clientY: y } = e;
      const timer = touch
        ? setTimeout(() => {
            if (wait.current?.pointer !== pointer) return;
            wait.current = null;
            capture(wall.current, pointer);
            start(id, false, x, y);
          }, HOLD_MS)
        : undefined;
      wait.current = { id, pointer, x, y, touch, timer };
    },
    onPointerMove: (e) => {
      const w = wait.current;
      if (w && w.pointer === e.pointerId) {
        const far = Math.hypot(e.clientX - w.x, e.clientY - w.y);
        if (w.touch && far > SLOP) {
          clearTimeout(w.timer);
          wait.current = null;
        } else if (!w.touch && far > NUDGE) {
          wait.current = null;
          capture(wall.current, e.pointerId);
          start(w.id, false, w.x, w.y);
        }
      }
      const l = lift.current;
      if (!l || l.keys) return;
      l.px = e.clientX;
      l.py = e.clientY;
      place();
    },
    onPointerUp: () => {
      if (lift.current && !lift.current.keys) end(true);
      else end(false);
    },
    onPointerCancel: () => end(false),
    onClickCapture: (e) => {
      if (!swallow.current) return;
      swallow.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    onContextMenu: (e) => {
      if (move && (wait.current || lift.current)) e.preventDefault();
    },
    onDragStart: (e) => {
      if (move) e.preventDefault();
    },
    onKeyDown: (e) => {
      if (!move) return;
      const id = idOf((e.target as Element).closest(".ar-pick")?.parentElement ?? null);
      const l = lift.current;
      if (e.key === " " && id !== undefined) {
        e.preventDefault();
        if (l?.keys) end(true);
        else if (!l) start(id, true);
        return;
      }
      if (!l?.keys) return;
      if (e.key === "Escape") {
        e.preventDefault();
        end(false);
        return;
      }
      const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
      if (step === 0) return;
      e.preventDefault();
      const order = drawn.current;
      const to = Math.max(0, Math.min(order.length - 1, order.indexOf(l.id) + step));
      if (to === order.indexOf(l.id)) return;
      setHeld(moved(order, l.id, to));
      setSay({ kind: "move", id: l.id, n: to + 1, total: order.length });
    },
  };

  useEffect(() => {
    const l = lift.current;
    if (!l?.keys) return;
    const el = wall.current ? cellsIn(wall.current).find((x) => x.dataset.block === l.id) : undefined;
    const a = el?.querySelector<HTMLElement>(".ar-pick");
    if (a && document.activeElement !== a) a.focus();
  });

  return { ids: shown, lifted, say, bind };
}
