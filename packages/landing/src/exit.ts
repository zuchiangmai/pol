// Clock-backed exit guard for @pol/landing.
// Animation frames drive the visual landing, while a 250 ms timer ensures the overlay still clears
// when a background tab, covered window, or embedded webview suspends requestAnimationFrame.

/** No frame for this long: the browser has stopped delivering animation frames. */
export const STALLED_MS = 1000;

/** Maximum time the overlay may remain after the page underneath is ready, even with slow frames. */
export const AT_MOST_MS = 4000;

/** Delay before showing the slow-network notice while waiting on boot progress. */
export const SLOW_AFTER_MS = 7000;

/** Snapshot of landing exit signals, all timestamps in performance.now() milliseconds. */
export interface ExitState {
  /** When the page underneath was first observed ready (data-pol-ready="1"); undefined until then. */
  readonly readyAt: number | undefined;
  /** Whether pol reported boot failure (data-pol-boot="failed"). */
  readonly failed: boolean;
  /** Timestamp of the most recent animation frame (or start time before any frame). */
  readonly lastFrameAt: number;
  readonly now: number;
}

/**
 * Whether the landing overlay must leave immediately without waiting for another animation frame.
 * Never leaves before the underlying page is drawn or boot has failed.
 */
export function leaveByClock(state: ExitState): boolean {
  const stalled = state.now - state.lastFrameAt > STALLED_MS;
  if (state.failed) return stalled;
  if (state.readyAt === undefined) return false;
  return stalled || state.now - state.readyAt > AT_MOST_MS;
}

export interface ExitSignals {
  readonly ready: () => boolean;
  readonly failed: () => boolean;
  readonly lastFrameAt: () => number;
}

/** Polls leaveByClock every 250 ms until it returns true, invokes `leave` once, and returns a stop handle. */
export function watchExit(signals: ExitSignals, leave: (failed: boolean) => void): () => void {
  let readyAt: number | undefined;
  const timer = setInterval(() => {
    const now = performance.now();
    if (readyAt === undefined && signals.ready()) readyAt = now;
    const failed = signals.failed();
    if (!leaveByClock({ readyAt, failed, lastFrameAt: signals.lastFrameAt(), now })) return;
    clearInterval(timer);
    leave(failed);
  }, 250);
  return () => clearInterval(timer);
}
