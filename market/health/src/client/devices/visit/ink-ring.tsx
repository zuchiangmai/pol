import type { ReactNode } from "react";
import type { Arc } from "./ring.ts";

const GAP = 0.012;
const MID = 200;
const RADIUS = 164;

const at = (turn: number, r: number): string => {
  const a = turn * 2 * Math.PI;
  return `${(MID + r * Math.sin(a)).toFixed(2)} ${(MID - r * Math.cos(a)).toFixed(2)}`;
};

export function arcPath(from: number, to: number, r: number): string {
  const [a, b] = [from + GAP, to - GAP];
  return `M${at(a, r)}A${r} ${r} 0 ${b - a > 0.5 ? 1 : 0} 1 ${at(b, r)}`;
}

export function InkRing({ arcs, inking = false, children }: { arcs: readonly Arc[]; inking?: boolean; children?: ReactNode }) {
  return (
    <div className="h-ink" data-inking={inking ? "" : undefined}>
      <svg viewBox="28 28 344 344" aria-hidden="true">
        {arcs.map((a, i) => {
          const d = arcPath(a.from, a.to, RADIUS);
          return (
            <g key={a.from}>
              <path className="h-ink-t" d={d} />
              {a.fill > 0 ? (
                <path
                  className="h-ink-f"
                  d={d}
                  pathLength={1}
                  strokeDasharray={`${a.fill} 2`}
                  style={{ animationDelay: `${(i * 1.4) / arcs.length}s` }}
                />
              ) : null}
            </g>
          );
        })}
      </svg>
      <div className="h-ink-in">{children}</div>
    </div>
  );
}
