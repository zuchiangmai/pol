import { type ReactNode, useEffect, useRef } from "react";
import { useCalm } from "../ink/still.ts";
import type { Moves } from "./frames.ts";

const PETALS = [0, 1, 2, 3, 4, 5];

const Petals = () => PETALS.map((i) => <i key={i} data-petal={i} />);

export function Flower({
  size,
  moves = null,
  since = 0,
  onEnd,
  beat = null,
  dim = false,
  ring = null,
  children,
}: {
  size: number | string;
  moves?: Moves | null;
  since?: number;
  onEnd?: () => void;
  beat?: number | null;
  dim?: boolean;
  ring?: number | null;
  children?: ReactNode;
}) {
  const glow = useRef<HTMLDivElement>(null);
  const turn = useRef<HTMLDivElement>(null);
  const trail = useRef<HTMLDivElement>(null);
  const pulse = useRef<Animation[]>([]);
  const ended = useRef(onEnd);
  ended.current = onEnd;
  const calm = useCalm();

  useEffect(() => {
    if (!moves) return;
    const petals = [...(turn.current?.children ?? [])].map((el) => [el, moves.petal, "::before"] as const);
    const parts = [
      [glow.current, moves.glow] as const,
      [turn.current, moves.turn] as const,
      [trail.current, moves.trail] as const,
      ...petals,
    ];
    const runs = parts.flatMap(([el, frames, pseudoElement]) => {
      if (!el?.animate || !frames.length) return [];
      const run = el.animate(frames, { duration: moves.ms, fill: "forwards", ...(pseudoElement ? { pseudoElement } : {}) });
      if (since) run.currentTime = performance.now() - since;
      return [run];
    });
    runs[0]?.finished?.then(
      () => ended.current?.(),
      () => undefined,
    );
    for (const run of runs.slice(1)) run.finished?.catch(() => undefined);
    return () => {
      for (const run of runs) run.cancel();
    };
  }, [moves, since]);

  const beats = beat !== null && beat > 0 && !calm;
  useEffect(() => {
    if (!beats) return;
    const each = { duration: 60_000, iterations: Number.POSITIVE_INFINITY };
    const runs = [
      turn.current?.animate?.(
        [
          { transform: "scale(.93)", easing: "cubic-bezier(.2, .7, .3, 1)" },
          { transform: "scale(1)", offset: 0.16, easing: "ease-in-out" },
          { transform: "scale(.93)", offset: 0.75 },
          { transform: "scale(.93)" },
        ],
        each,
      ),
      trail.current?.animate?.(
        [
          { transform: "scale(.93)", opacity: 0 },
          { transform: "scale(1)", opacity: 0.4, offset: 0.16, easing: "ease-out" },
          { transform: "scale(1.09)", opacity: 0, offset: 0.8 },
          { transform: "scale(1.09)", opacity: 0 },
        ],
        each,
      ),
    ].filter((run) => run !== undefined);
    for (const run of runs) run.finished?.catch(() => undefined);
    pulse.current = runs;
    return () => {
      for (const run of runs) run.cancel();
      pulse.current = [];
    };
  }, [beats]);
  useEffect(() => {
    if (beats && beat) for (const run of pulse.current) run.updatePlaybackRate(beat);
  }, [beats, beat]);

  return (
    <div className="h-fl" style={{ inlineSize: size }} data-dim={dim ? "" : undefined} data-ring={ring === null ? undefined : ""}>
      <div className="h-fl-all" aria-hidden="true">
        {ring === null ? null : (
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="48" />
            {ring > 0 ? <circle cx="50" cy="50" r="48" pathLength={1} strokeDasharray={`${Math.min(1, ring)} 1`} data-on="" /> : null}
          </svg>
        )}
        <div className="h-fl-glow" ref={glow}>
          <div className="h-fl-p h-fl-trail" ref={trail}>
            <Petals />
          </div>
          <div className="h-fl-p" ref={turn}>
            <Petals />
          </div>
        </div>
      </div>
      {children ? <div className="h-fl-in">{children}</div> : null}
    </div>
  );
}
