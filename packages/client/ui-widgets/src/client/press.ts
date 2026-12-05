import { type MouseEvent, type PointerEvent, useRef } from "react";

const HOLD_MS = 500;
const SLOP = 10;

interface Held {
  readonly onPointerDown: (event: PointerEvent) => void;
  readonly onPointerMove: (event: PointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onPointerLeave: () => void;
  readonly onClickCapture: (event: MouseEvent) => void;
  readonly onContextMenu: (event: MouseEvent) => void;
}

/**
 * Calls `held` when a finger or the mouse's main button rests on the element for HOLD_MS without moving: the press that
 * began it then opens nothing. The menu a long press or the mouse's other button would open (contextmenu, also the
 * keyboard's menu key) calls `held` instead.
 */
export function useHold(held: () => void): Held {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const from = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);
  const fired = useRef(false);
  const stop = (): void => {
    clearTimeout(timer.current);
    from.current = undefined;
  };
  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      stop();
      fired.current = false;
      from.current = { x: event.clientX, y: event.clientY };
      timer.current = setTimeout(() => {
        from.current = undefined;
        fired.current = true;
        held();
      }, HOLD_MS);
    },
    onPointerMove: (event) => {
      const at = from.current;
      if (at && Math.hypot(event.clientX - at.x, event.clientY - at.y) > SLOP) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onPointerLeave: stop,
    onClickCapture: (event) => {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu: (event) => {
      event.preventDefault();
      held();
    },
  };
}

/**
 * As `useHold`, for the mouse alone and only while `can` says so: a finger or pen held, and the mouse's other button,
 * are left to the menu of what is pressed. The click a hold ends in opens nothing, whatever `can` says by then.
 */
export function useMouseHold(held: () => void, can: () => boolean): Omit<Held, "onContextMenu"> {
  const hold = useHold(held);
  return {
    onPointerDown: (event) => {
      if (event.pointerType === "mouse" && can()) hold.onPointerDown(event);
    },
    onPointerMove: hold.onPointerMove,
    onPointerUp: hold.onPointerUp,
    onPointerCancel: hold.onPointerCancel,
    onPointerLeave: hold.onPointerLeave,
    onClickCapture: hold.onClickCapture,
  };
}
