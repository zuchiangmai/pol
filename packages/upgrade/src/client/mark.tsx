import { Sigil } from "@pol/ui-kit/tree";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { stillness } from "./motion.ts";

export const markOf = (oldId: string): string => `did:v02:${oldId}`;

export interface Flight {
  readonly slot: string;
  readonly value: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

export type FlightRef = RefObject<Flight | undefined>;

interface PersonMarkProps {
  readonly value: string;
  readonly size: number;
  readonly slot: string;
  readonly flight?: FlightRef;
}

export function PersonMark({ value, size, slot, flight }: PersonMarkProps): ReactNode {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [was, setWas] = useState<string | undefined>(undefined);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !flight) return;
    const measure = (): Flight => {
      const box = node.getBoundingClientRect();
      return { slot, value, x: box.left, y: box.top, size: box.width };
    };
    const now = measure();
    const was = flight.current;
    flight.current = now;
    if (was && was.slot !== slot && was.size > 0 && now.size > 0) {
      node.style.setProperty("--upg-fx", `${was.x - now.x}px`);
      node.style.setProperty("--upg-fy", `${was.y - now.y}px`);
      node.style.setProperty("--upg-fs", String(was.size / now.size));
      node.classList.add("upg-fly");
      if (was.value !== value && !stillness()) setWas(was.value);
    }
    return () => {
      if (node.isConnected && flight.current?.slot === slot) flight.current = measure();
    };
  }, [slot, flight, value]);
  return (
    <span ref={ref} className={`upg-mark upg-mark-${slot}`}>
      <Sigil value={value} size={size} />
      {was === undefined ? null : (
        <span className="upg-was" aria-hidden="true" onAnimationEnd={() => setWas(undefined)}>
          <Sigil value={was} size={size} />
        </span>
      )}
    </span>
  );
}
