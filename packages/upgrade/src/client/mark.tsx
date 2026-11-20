// The person's sigil in the guide: on the card of 升级你的身份, then at the end
// of the bar while their records move. It is one mark in two places: when the
// screen changes under it, it travels from where it was drawn to where it is
// drawn now (upgrade.css `upg-fly`), so the person keeps their eye on
// themselves.

import { Sigil } from "@pol/ui/tree";
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";

/**
 * What an old identity's sigil is drawn from: the stand-in the city writes a V0.2 identity as until its person signs
 * with a DID of their own (@pol/app-kit kinds/v02.ts `standIn`). The mark on the card is then the one the city's
 * pages draw beside what that person wrote in V0.2.
 */
export const markOf = (oldId: string): string => `did:v02:${oldId}`;

/** Where the mark was last drawn: which place, and its box in the window. */
export interface Flight {
  readonly slot: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/** Kept by the guide across its screens; each mark reads where the last one was and says where it is. */
export type FlightRef = RefObject<Flight | undefined>;

export interface PersonMarkProps {
  /** What the sigil is drawn from. */
  readonly value: string;
  readonly size: number;
  /** The place it is drawn in: "card" or "bar". */
  readonly slot: string;
  /** Left out for a mark that stays where it is. */
  readonly flight?: FlightRef;
}

export function PersonMark({ value, size, slot, flight }: PersonMarkProps): ReactNode {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !flight) return;
    const measure = (): Flight => {
      const box = node.getBoundingClientRect();
      return { slot, x: box.left, y: box.top, size: box.width };
    };
    const now = measure();
    const was = flight.current;
    flight.current = now;
    if (was && was.slot !== slot && was.size > 0 && now.size > 0) {
      // From where it was, at the size it had there, to its own place.
      node.style.setProperty("--upg-fx", `${was.x - now.x}px`);
      node.style.setProperty("--upg-fy", `${was.y - now.y}px`);
      node.style.setProperty("--upg-fs", String(was.size / now.size));
      node.classList.add("upg-fly");
    }
    return () => {
      // The page may have been scrolled since: where it is when it leaves is where the next one starts.
      if (node.isConnected && flight.current?.slot === slot) flight.current = measure();
    };
  }, [slot, flight]);
  return (
    <span ref={ref} className={`upg-mark upg-mark-${slot}`}>
      <Sigil value={value} size={size} />
    </span>
  );
}
