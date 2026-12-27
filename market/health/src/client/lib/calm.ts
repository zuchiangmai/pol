export interface Calm {
  on(): boolean;
  set(): void;
  after(start: () => () => void): () => void;
}

export function createCalm(): Calm {
  let on = false;
  const waiting = new Set<() => void>();
  return {
    on: () => on,
    set() {
      if (on) return;
      on = true;
      for (const fn of [...waiting]) fn();
      waiting.clear();
    },
    after(start) {
      if (on) return start();
      let stop: (() => void) | undefined;
      const go = () => {
        stop = start();
      };
      waiting.add(go);
      return () => {
        waiting.delete(go);
        stop?.();
      };
    },
  };
}

const IDLE_MS = 2_000;
const PAINT_MS = 200;

export function whenIdle(fn: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(fn, { timeout: IDLE_MS });
    return () => cancelIdleCallback(id);
  }
  const timer = setTimeout(fn, PAINT_MS);
  return () => clearTimeout(timer);
}

interface Reach {
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  online(): boolean;
  onOnline(fn: () => void): () => void;
}

export function reachOf(d: Reach): Pick<Reach, "visible" | "onVisible"> {
  const can = () => d.visible() && d.online();
  return {
    visible: can,
    onVisible(fn) {
      const go = () => can() && fn();
      const offs = [d.onVisible(go), d.onOnline(go)];
      return () => {
        for (const off of offs) off();
      };
    },
  };
}
