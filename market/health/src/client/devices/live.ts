import type { LiveOf } from "./lab-session-flow.ts";

export const QUIET_MS = 45_000;
export const DOWN_MS = 10_000;
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const WATCH_MS = 5_000;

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

export function keepLive<St, Sm>(open: (on: LiveOf<St, Sm>) => () => void, on: LiveOf<St, Sm>, wake: Wake = browserWake): () => void {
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

export async function reloadWhenReachable(probe: () => Promise<boolean>, reload: () => void): Promise<boolean> {
  const ok = await probe().catch(() => false);
  if (ok) reload();
  return ok;
}

export function dueForRestart(now: Date, loadedAt: number, open: number): boolean {
  return now.getHours() === 4 && now.getTime() - loadedAt > 2 * 3_600_000 && open === 0;
}

const CHECK_MS = 60_000;
const BROKEN_RELOAD_MS = 30_000;
const probe = async (): Promise<boolean> =>
  (await fetch(location.href, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(10_000) })).ok;
const reload = (): void => location.reload();

export function onHidden(run: () => void): () => void {
  const changed = (): void => {
    if (document.visibilityState === "hidden") run();
  };
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}

export function holdScreen(): () => void {
  let lock: WakeLockSentinel | undefined;
  let gone = false;
  const take = async (): Promise<void> => {
    if (gone || document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
    try {
      const got = await navigator.wakeLock.request("screen");
      if (gone) void got.release().catch(() => undefined);
      else lock = got;
    } catch {
      lock = undefined;
    }
  };
  const shown = (): void => void take();
  void take();
  document.addEventListener("visibilitychange", shown);
  return () => {
    gone = true;
    document.removeEventListener("visibilitychange", shown);
    void lock?.release().catch(() => undefined);
  };
}

export function keepScreen(open: () => number): () => void {
  const loadedAt = Date.now();
  const release = holdScreen();
  const daily = setInterval(() => {
    if (dueForRestart(new Date(), loadedAt, open())) void reloadWhenReachable(probe, reload);
  }, CHECK_MS);
  return () => {
    clearInterval(daily);
    release();
  };
}

export function restartSoon(): () => void {
  const timer = setInterval(() => void reloadWhenReachable(probe, reload), BROKEN_RELOAD_MS);
  return () => clearInterval(timer);
}
