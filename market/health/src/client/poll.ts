export const SLOW_MS = 5 * 60_000;
export const FAST_MS = 30_000;
const BOOST_MS = 60 * 60_000;

/** 下一次隔多久：加速期内 30 秒，否则 5 分钟 */
export const nextDelay = (now: number, boostUntil: number): number => (now < boostUntil ? FAST_MS : SLOW_MS);

interface PollerDeps {
  run(): Promise<unknown>;
  now?: () => number;
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface Poller {
  start(): void;
  stop(): void;
  /** 出示身份码或扫过自助码：此后 1 小时内每 30 秒 */
  boost(): void;
}

export function createPoller(deps: PollerDeps): Poller {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let boostUntil = 0;
  let timer: unknown = null;
  let on = false;
  let off: (() => void) | null = null;

  const arm = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (!on || !deps.visible()) return;
    timer = setTimer(tick, nextDelay(now(), boostUntil));
  };
  const tick = () => {
    timer = null;
    if (!on) return;
    if (!deps.visible()) return;
    void Promise.resolve(deps.run())
      .catch(() => {})
      .finally(arm);
  };
  const visibleNow = () => {
    if (!on || !deps.visible()) return;
    if (timer !== null) clearTimer(timer);
    timer = null;
    tick();
  };

  return {
    start() {
      if (on) return;
      on = true;
      off = deps.onVisible(visibleNow);
      visibleNow();
    },
    stop() {
      on = false;
      off?.();
      off = null;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    boost() {
      boostUntil = now() + BOOST_MS;
      arm();
    },
  };
}
