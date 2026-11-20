// The guide's motion that CSS alone cannot do (upgrade.css has the rest): a
// number that counts up to its new value, and whether a part came after the
// screen it is on was first drawn. Nothing moves for a person who asked for
// less motion.

import { useEffect, useRef, useState } from "react";

/** How long a number takes to reach its new value. */
const COUNT_MS = 600;

/** Whether the person asked the system for less motion. */
export function stillness(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * `target`, reached by counting from the number shown before. The first number is shown at once; a smaller one too,
 * since a count never runs backwards.
 */
export function useCountUp(target: number): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (target <= start || stillness() || typeof requestAnimationFrame !== "function") {
      from.current = target;
      setShown(target);
      return;
    }
    let frame = 0;
    const began = performance.now();
    const step = (now: number): void => {
      const p = Math.min(1, (now - began) / COUNT_MS);
      // Fast at first, slowing into the number.
      const value = Math.round(start + (target - start) * (1 - (1 - p) ** 3));
      from.current = value;
      setShown(value);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

/** False while a screen is first drawn, true afterwards: what comes later may show that it changed. */
export function useSettled(): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  return settled;
}
