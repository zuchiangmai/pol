import { clockOpts, fmt } from "@pol/locale/words";
import { clockOf } from "@pol/ui/helpers";

const HOUR = 3_600_000;

/** When something was added, as a list shows it: how long ago within the hour, then the time itself (with its year when that is not this year's). */
export function when(at: number, now: number = Date.now()): string {
  const x = Math.min(at, now);
  if (now - x < HOUR) return fmt.ago(x, now);
  if (new Date(x).getFullYear() !== new Date(now).getFullYear())
    return fmt.dateTime(x, { year: "numeric", month: "short", day: "numeric", ...clockOpts() });
  return clockOf(x, now);
}
