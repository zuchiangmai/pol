import { useEffect, useRef, useState } from "react";
import { useCalm } from "../ink/still.ts";
import flowers from "./flowers.svg";
import still from "./flowers-still.svg";
import { scatter } from "./stars.ts";

const OPEN_MS = 2600;
const FADE_MS = 400;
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
  const flower = useRef<HTMLImageElement>(null);
  const sky = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState(false);
  const [out, setOut] = useState<"stars" | "fade" | null>(null);
  const [petals] = useState(() => {
    const picture = new Image();
    picture.src = still;
    return picture;
  });
  const over = useRef(done);
  over.current = done;

  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => over.current(), LATE_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    let stop: (() => void) | null = null;
    let fading: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      const at = flower.current?.getBoundingClientRect();
      const seen = !!at && at.bottom > 0 && at.top < window.innerHeight;
      if (!calm && seen && sky.current) stop = scatter(sky.current, petals, { x: at.x, y: at.y, size: at.width }, () => over.current());
      setOut(stop ? "stars" : "fade");
      if (!stop) fading = setTimeout(() => over.current(), FADE_MS);
    }, OPEN_MS);
    return () => {
      clearTimeout(timer);
      clearTimeout(fading);
      stop?.();
    };
  }, [shown, calm, petals]);

  return (
    <div className="h-bloom" data-out={out ?? undefined}>
      <img
        ref={flower}
        src={calm ? still : flowers}
        alt=""
        width={184}
        height={184}
        onLoad={() => setShown(true)}
        onError={() => over.current()}
      />
      <canvas ref={sky} popover="manual" className="h-stars" />
    </div>
  );
}
