export const scopeHost = (): HTMLElement | undefined => document.querySelector<HTMLElement>(".ui-portals") ?? undefined;

interface IdleHost {
  readonly requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
  readonly cancelIdleCallback?: (id: number) => void;
}

export function scheduleIdle(cb: () => void): () => void {
  let off = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idleId: number | undefined;
  const host = globalThis as IdleHost;
  const run = (): void => {
    if (off) return;
    const d = typeof document !== "undefined" ? document.documentElement.dataset : undefined;
    if (d?.polBoot && d.polReady !== "1") {
      timer = setTimeout(run, 200);
      return;
    }
    if (typeof host.requestIdleCallback === "function") {
      idleId = host.requestIdleCallback(
        () => {
          idleId = undefined;
          if (!off) cb();
        },
        { timeout: 2_000 },
      );
    } else {
      timer = setTimeout(() => {
        timer = undefined;
        if (!off) cb();
      }, 50);
    }
  };
  timer = setTimeout(run, 0);
  return () => {
    off = true;
    clearTimeout(timer);
    if (idleId !== undefined) host.cancelIdleCallback?.(idleId);
  };
}
