import type { LiveHandlers } from "./bike-flow.ts";

/** No event for this long and the stream is reopened: the server pings every 15 s, but pings never reach EventSource handlers */
export const QUIET_MS = 45_000;
/** A connection still failing after this long is closed and opened again by hand, with backoff */
export const DOWN_MS = 10_000;
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const WATCH_MS = 5_000;

/** What brings the screen back to life at once: the network returning, or the page being shown again */
export type Wake = (fn: () => void) => () => void;

const browserWake: Wake = (fn) => {
  const shown = (): void => {
    if (document.visibilityState === "visible") fn();
  };
  const back = (e: PageTransitionEvent): void => {
    if (e.persisted) fn();
  };
  addEventListener("online", fn);
  addEventListener("pageshow", back);
  document.addEventListener("visibilitychange", shown);
  return () => {
    removeEventListener("online", fn);
    removeEventListener("pageshow", back);
    document.removeEventListener("visibilitychange", shown);
  };
};

/**
 * Keeps one live stream open for a screen that never closes: reopens it when it falls silent, when a connection keeps
 * failing (with backoff), and as soon as the network or the page comes back. `on.connected(false)` only while it is down.
 */
export function keepLive(open: (on: LiveHandlers) => () => void, on: LiveHandlers, wake: Wake = browserWake): () => void {
  let close: (() => void) | null = null;
  let heard = Date.now();
  let fails = 0;
  let stopped = false;
  let down: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const beat = (): void => {
    heard = Date.now();
  };
  const connect = (): void => {
    if (stopped) return;
    clearTimeout(retry);
    clearTimeout(down);
    retry = undefined;
    down = undefined;
    close?.();
    beat();
    close = open({
      state: (s) => {
        beat();
        on.state(s);
      },
      sample: (s) => {
        beat();
        on.sample(s);
      },
      connected: (c) => {
        if (c) {
          fails = 0;
          beat();
          clearTimeout(down);
          down = undefined;
        } else if (down === undefined) {
          down = setTimeout(failed, DOWN_MS);
        }
        on.connected(c);
      },
    });
  };
  const failed = (): void => {
    down = undefined;
    close?.();
    close = null;
    on.connected(false);
    fails += 1;
    retry = setTimeout(connect, Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.min(fails - 1, 6)));
  };
  const watch = setInterval(() => {
    if (close && Date.now() - heard >= QUIET_MS) connect();
  }, WATCH_MS);
  const offWake = wake(connect);
  connect();
  return () => {
    stopped = true;
    clearInterval(watch);
    clearTimeout(retry);
    clearTimeout(down);
    offWake();
    close?.();
    close = null;
  };
}

/** Reloads the page only once the server answers, so a screen nobody tends never reloads into an offline error page */
export async function reloadWhenReachable(probe: () => Promise<boolean>, reload: () => void): Promise<boolean> {
  const ok = await probe().catch(() => false);
  if (ok) reload();
  return ok;
}

/** Whether the screen should take its daily fresh start now: in the small hours, long after it last loaded, and with nobody riding */
export function dueForRestart(now: Date, loadedAt: number, open: number): boolean {
  return now.getHours() === 4 && now.getTime() - loadedAt > 2 * 3_600_000 && open === 0;
}

const CHECK_MS = 60_000;
const BROKEN_RELOAD_MS = 30_000;
const probe = async (): Promise<boolean> => (await fetch(location.href, { method: "HEAD", cache: "no-store" })).ok;
const reload = (): void => location.reload();

/** Keeps the room's screen awake while shown, and gives it its daily fresh start; `open` is how many tests are running. Returns the stop */
export function keepScreen(open: () => number): () => void {
  const loadedAt = Date.now();
  let lock: WakeLockSentinel | undefined;
  let gone = false;
  const take = async (): Promise<void> => {
    if (gone || document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
    try {
      lock = await navigator.wakeLock.request("screen");
    } catch {
      lock = undefined;
    }
  };
  const shown = (): void => void take();
  void take();
  document.addEventListener("visibilitychange", shown);
  const daily = setInterval(() => {
    if (dueForRestart(new Date(), loadedAt, open())) void reloadWhenReachable(probe, reload);
  }, CHECK_MS);
  return () => {
    gone = true;
    clearInterval(daily);
    document.removeEventListener("visibilitychange", shown);
    void lock?.release().catch(() => undefined);
  };
}

/** After a crash: reloads once the server answers, trying every 30 s. Returns the stop */
export function restartSoon(): () => void {
  const timer = setInterval(() => void reloadWhenReachable(probe, reload), BROKEN_RELOAD_MS);
  return () => clearInterval(timer);
}
