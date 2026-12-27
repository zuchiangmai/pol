import { heightsOf, type Noise, type Reading } from "../lib/health/score/change.ts";

const EDGE = 4;
const SHOWN = 12;

export function Spark({ days, noise }: { days: readonly Reading[]; noise: Noise }) {
  const list = days.slice(-SHOWN);
  const first = list[0];
  const last = list.at(-1);
  if (!first || !last) return null;
  const y = heightsOf(
    list.map((r) => r.v),
    noise,
  );
  const x = (at: number): number => EDGE + ((at - first.at) / (last.at - first.at || 1)) * (100 - 2 * EDGE);
  return (
    <span className="h-spark" data-one={list.length < 2 ? "" : undefined} aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {list.length > 1 ? <polyline points={list.map((r) => `${x(r.at).toFixed(2)},${y(r.v).toFixed(2)}`).join(" ")} /> : null}
      </svg>
      {list.map((r) => (
        <i key={r.at} data-now={r === last ? "" : undefined} style={{ left: `${x(r.at)}%`, top: `${y(r.v)}%` }} />
      ))}
    </span>
  );
}
