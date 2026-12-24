import { useEffect, useRef, useState } from "react";
import { useCalm } from "../ink/still.ts";
import { dissolve } from "./dust.ts";
import flowers from "./flowers.svg";
import still from "./flowers-still.svg";

const SIZE = 184;
const OPEN_MS = 2400;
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
  const [phase, setPhase] = useState<"wait" | "open" | "dust" | "fade">("wait");
  const dust = useRef<HTMLCanvasElement>(null);
  const [petals] = useState(() => {
    const picture = new Image();
    picture.src = still;
    return picture;
  });
  const over = useRef(done);
  over.current = done;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  useEffect(() => {
    if (phase === "dust") return;
    const go = () => {
      if (phase !== "open") return over.current();
      if (!calm && dust.current) stop.current = dissolve(dust.current, petals, SIZE, () => over.current());
      setPhase(stop.current ? "dust" : "fade");
    };
    const timer = setTimeout(go, phase === "wait" ? LATE_MS : phase === "open" ? OPEN_MS : FADE_MS);
    return () => clearTimeout(timer);
  }, [phase, calm, petals]);

  return (
    <div className="h-bloom" data-out={phase === "dust" || phase === "fade" ? phase : undefined}>
      <img
        src={calm ? still : flowers}
        alt=""
        width={SIZE}
        height={SIZE}
        onLoad={() => setPhase((p) => (p === "wait" ? "open" : p))}
        onError={() => over.current()}
      />
      <canvas ref={dust} />
    </div>
  );
}
