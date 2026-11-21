/* 收件轮询的时间表（协议 3.2）：只在健康页面开着时。
   打开时取一次；切回前台取一次；开着时每 5 分钟；出示过身份码或扫过自助码后 1 小时内每 30 秒。
   没有后台轮询、没有 Web Push（协议 7）：页面在后台时不取。纯函数加一个很小的调度器，计时器和可见性都由外面给。 */

export const SLOW_MS = 5 * 60_000;
export const FAST_MS = 30_000;
export const BOOST_MS = 60 * 60_000;

/** 下一次隔多久：加速期内 30 秒，否则 5 分钟 */
export const nextDelay = (now: number, boostUntil: number): number => (now < boostUntil ? FAST_MS : SLOW_MS);

export interface PollerDeps {
  /** 取一趟；重叠由它自己处理（inbox.pollOnce 同一时刻只跑一趟） */
  run(): Promise<unknown>;
  now?: () => number;
  visible(): boolean;
  /** 页面切回前台时调 fn；返回取消订阅 */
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
