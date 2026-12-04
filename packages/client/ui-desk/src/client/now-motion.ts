import { type CSSProperties, type PointerEvent, useEffect, useRef, useState } from "react";

const LEAN = 10;
const REACH = 220;
const ROLL = 700;
const TURN = 5000;
const STILL = "(prefers-reduced-motion: reduce)";

const still = (): boolean => typeof matchMedia === "function" && matchMedia(STILL).matches;

interface Press {
  readonly style: CSSProperties | undefined;
  readonly pressed: boolean;
  readonly on: {
    readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerUp: () => void;
    readonly onPointerLeave: () => void;
    readonly onPointerCancel: () => void;
  };
}

/**
 * Metro's tilt: a pressed tile leans away under the finger, the edge pressed going in, and comes back when let go. A
 * large tile leans less than a small one, as a larger plate would.
 */
export function usePress(): Press {
  const [lean, setLean] = useState<CSSProperties | undefined>(undefined);
  const down = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const x = (event.clientX - box.left) / box.width - 0.5;
    const y = (event.clientY - box.top) / box.height - 0.5;
    const depth = Math.min(1, REACH / Math.max(box.width, box.height));
    setLean({ "--nw-rx": `${(-y * LEAN * depth).toFixed(2)}deg`, "--nw-ry": `${(x * LEAN * depth).toFixed(2)}deg` } as CSSProperties);
  };
  const up = (): void => setLean(undefined);
  return {
    style: lean,
    pressed: lean !== undefined,
    on: { onPointerDown: down, onPointerUp: up, onPointerLeave: up, onPointerCancel: up },
  };
}

/** A figure that rolls from what it showed to `n` whenever `n` changes; with reduced motion it jumps. */
export function useCount(n: number): number {
  const [shown, setShown] = useState(n);
  const last = useRef(n);
  useEffect(() => {
    const from = last.current;
    last.current = n;
    if (from === n) return;
    if (still() || typeof requestAnimationFrame !== "function") {
      setShown(n);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const step = (time: number): void => {
      const k = Math.min(1, Math.max(0, (time - start) / ROLL));
      setShown(Math.round(from + (n - from) * (1 - (1 - k) ** 3)));
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [n]);
  return shown;
}

/**
 * A live tile's turning through `count` faces, one every five seconds, from the first. It holds still while the
 * person holds it (hovers or focuses it), and with reduced motion it stays on the first.
 */
export function useTurns(count: number): { readonly at: number; readonly hold: (held: boolean) => void } {
  const [at, setAt] = useState(0);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (count < 2 || held || still()) return;
    const timer = setInterval(() => setAt((k) => (k + 1) % count), TURN);
    return () => clearInterval(timer);
  }, [count, held]);
  return { at: count > 0 ? at % count : 0, hold: setHeld };
}
