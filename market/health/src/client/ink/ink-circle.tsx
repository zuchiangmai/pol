import { useEffect, useMemo, useRef } from "react";
import { brushOf, type Mark, paint } from "./circle.ts";
import { useTheme } from "./still.ts";

export function InkCircle({ id, size, mark }: { id: string; size: number; mark: Mark | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();
  const brush = useMemo(() => brushOf(id, size), [id, size]);

  useEffect(() => {
    void theme;
    const el = canvas.current;
    if (!el || !mark) return;
    const sharp = Math.min(2, window.devicePixelRatio || 1);
    el.width = size * sharp;
    el.height = size * sharp;
    const ctx = el.getContext("2d");
    ctx?.scale(sharp, sharp);
    if (ctx) paint(ctx, brush, mark, getComputedStyle(el).color);
  }, [brush, mark, size, theme]);

  return (
    <div className="h-ink" style={{ maxInlineSize: size }} aria-hidden="true">
      {mark ? (
        <canvas ref={canvas} />
      ) : (
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="36" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
    </div>
  );
}
