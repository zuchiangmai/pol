import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { brushOf, type Mark, paint } from "./circle.ts";
import { useCalm, useTheme } from "./still.ts";

const FADE_MS = 600;
const SWELL = 1.012;
const LUNG = 1.05;
const BREATHS = 5;

function clean(canvas: HTMLCanvasElement | null, size: number): CanvasRenderingContext2D | null {
  if (!canvas) return null;
  const sharp = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = size * sharp;
  canvas.height = size * sharp;
  const ctx = canvas.getContext("2d");
  ctx?.scale(sharp, sharp);
  return ctx;
}

export function InkCircle({
  id,
  size,
  mark,
  wash = false,
  line = 1,
  beat = null,
  breath = null,
  onRested,
  children,
}: {
  id: string;
  size: number;
  mark: Mark | null;
  wash?: boolean;
  line?: number;
  beat?: number | null;
  breath?: number | null;
  onRested?: () => void;
  children?: ReactNode;
}) {
  const now = useRef<HTMLCanvasElement>(null);
  const before = useRef<HTMLCanvasElement>(null);
  const shown = useRef("");
  const pulse = useRef<Animation | null>(null);
  const rested = useRef(onRested);
  rested.current = onRested;
  const calm = useCalm();
  const theme = useTheme();
  const brush = useMemo(() => brushOf(id, size), [id, size]);
  const key = mark ? `${id} ${mark.key} ${wash}` : "";

  useEffect(() => {
    void theme;
    const canvas = now.current;
    const old = before.current;
    if (!canvas || !old) return;
    if (shown.current && shown.current !== key && !calm) {
      const kept = clean(old, size);
      if (kept) {
        kept.globalAlpha = Number(getComputedStyle(canvas).opacity) || 1;
        kept.drawImage(canvas, 0, 0, size, size);
        old.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: "ease-out" });
      }
    }
    shown.current = key;
    canvas.style.opacity = wash ? "0.32" : "1";
    const ctx = clean(canvas, size);
    if (ctx && mark) paint(ctx, brush, mark, getComputedStyle(canvas).color);
  }, [brush, calm, key, mark, size, theme, wash]);

  const beats = beat !== null && beat > 0 && !calm;
  useEffect(() => {
    if (!beats) return;
    const run = now.current?.animate?.(
      [
        { transform: "scale(1)", easing: "ease-out" },
        { transform: `scale(${SWELL})`, offset: 0.1, easing: "ease-out" },
        { transform: "scale(1)", offset: 0.7 },
        { transform: "scale(1)" },
      ],
      { duration: 60_000, iterations: Number.POSITIVE_INFINITY },
    );
    run?.finished?.catch(() => undefined);
    pulse.current = run ?? null;
    return () => {
      run?.cancel();
      pulse.current = null;
    };
  }, [beats]);
  useEffect(() => {
    if (beats && beat) pulse.current?.updatePlaybackRate(beat);
  }, [beats, beat]);

  useEffect(() => {
    if (!breath) return;
    const run = now.current?.animate?.(
      [
        { transform: "scale(1)", easing: "cubic-bezier(.37, 0, .63, 1)" },
        { transform: `scale(${LUNG})`, offset: 0.4, easing: "cubic-bezier(.37, 0, .63, 1)" },
        { transform: "scale(1)" },
      ],
      { duration: 60_000 / breath, iterations: BREATHS },
    );
    run?.finished?.then(
      () => rested.current?.(),
      () => undefined,
    );
    return () => run?.cancel();
  }, [breath]);

  return (
    <div className="h-ink" style={{ maxInlineSize: size }}>
      <div aria-hidden="true">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          {line > 0 ? (
            <circle
              cx="50"
              cy="50"
              r="36"
              pathLength={1}
              strokeDasharray={line < 1 ? `${line} 1` : undefined}
              transform={`rotate(${brush.start} 50 50)`}
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
        <canvas ref={before} data-old="" />
        <canvas ref={now} />
      </div>
      {children ? <div className="h-ink-in">{children}</div> : null}
    </div>
  );
}
