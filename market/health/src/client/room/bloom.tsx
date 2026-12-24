import { useEffect, useRef, useState } from "react";
import { useCalm } from "../ink/still.ts";
import flowers from "./flowers.svg";
import still from "./flowers-still.svg";

const OPEN_MS = 2600;
const FADE_MS = 2400;
const LATE_MS = 6000;
const SWAP_MS = 3000;

let arrived: { stay: string; shown: number | null } | null = null;

export function markArrived(stay: string): void {
  arrived = { stay, shown: null };
}

export function justArrived(stay: string, now: number): boolean {
  if (arrived?.stay !== stay) return false;
  arrived.shown ??= now;
  return now - arrived.shown < SWAP_MS;
}

export function Bloom({ done }: { done: () => void }) {
  const calm = useCalm();
  const [phase, setPhase] = useState<"wait" | "open" | "fade">("wait");
  const over = useRef(done);
  over.current = done;

  useEffect(() => {
    const [ms, next] =
      phase === "wait"
        ? ([LATE_MS, () => over.current()] as const)
        : phase === "open"
          ? ([OPEN_MS, () => setPhase("fade")] as const)
          : ([FADE_MS, () => over.current()] as const);
    const timer = setTimeout(next, ms);
    return () => clearTimeout(timer);
  }, [phase]);

  return (
    <div className="h-bloom" data-out={phase === "fade" ? "" : undefined}>
      <img
        src={calm ? still : flowers}
        alt=""
        width={184}
        height={184}
        onLoad={() => setPhase((p) => (p === "wait" ? "open" : p))}
        onError={() => over.current()}
      />
    </div>
  );
}
