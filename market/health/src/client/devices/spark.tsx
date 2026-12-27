import { heightsOf, type Noise, type Reading } from "../lib/health/score/change.ts";

const EDGE = 4;
const SHOWN = 12;
export const LEAST = 3;

export function Spark({ days, noise }: { days: readonly Reading[]; noise: Noise }) {
  const list = days.slice(-SHOWN);
  const first = list[0];
  const last = list.at(-1);
  if (!first || !last || list.length < LEAST) return null;
  const y = heightsOf(
    list.map((r) => r.v),
    noise,
  );
  const x = (at: number): number => EDGE + ((at - first.at) / (last.at - first.at)) * (100 - 2 * EDGE);
  return (
    <span className="h-spark" aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={list.map((r) => `${x(r.at).toFixed(2)},${y(r.v).toFixed(2)}`).join(" ")} />
      </svg>
      {list.map((r) => (
        <i key={r.at} data-now={r === last ? "" : undefined} style={{ left: `${x(r.at)}%`, top: `${y(r.v)}%` }} />
      ))}
    </span>
  );
}
