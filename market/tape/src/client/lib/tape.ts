// What the recorder and its page need of a take's time (V0.2's lib/tape.js,
// the parts pol's recorder uses): how long one file of a take runs, how long
// to wait before handing a part to the city's speech-to-text service again,
// and a length written as 12:31 or 1:12:08.

/** One file of a take: the recorder stops the file every five minutes and starts the next at once. */
export const PART_MS = 5 * 60 * 1000;

/**
 * How many seconds to wait before handing a part again, longer each time; after this many tries the recorder stops
 * and waits for the person to press 重试.
 */
export const STT_WAIT: readonly number[] = [2, 5, 10, 20, 40, 60, 60, 60];

const two = (n: number): string => String(n).padStart(2, "0");

/** A length written as 12:31, or 1:12:08 from an hour on. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}

/** The recording's timer, always written as 00:41:07. */
export function timer(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
}
